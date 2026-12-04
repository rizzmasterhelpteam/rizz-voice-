import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction, type Router } from 'express';
import type {
  BillingCatalogResponse,
  BillingPlanId,
  CoachIntensity,
  ConversationTurn,
  CustomPracticeScenarioInput,
  OnboardingFrictionId,
  OnboardingGoalId,
  PracticeScenarioId,
  SavedSession,
} from '../src/types';
import {
  ANDROID_APP_ID,
  DAILY_PAID_TURN_LIMIT,
  INTENSITY_TO_LEGACY,
  LIVE_TOKEN_TTL_SECONDS,
  normalizeIntensity,
  ONBOARDING_FRICTIONS,
  ONBOARDING_GOALS,
  PRACTICE_SCENARIOS,
} from '../src/lib/policy';
import { RizzVoiceStore, verifyPassword, type StoredUserRecord } from './store';
import {
  generateCoachReply,
  generatePracticeFeedback,
  generatePracticeTurn,
  generateSessionRecap,
  synthesizeCoachSpeech,
  transcribeAudioClip,
} from './gemini';

export interface HandlerOptions {
  store: RizzVoiceStore;
  allowDevPreviewBilling?: boolean;
  aiOverrides?: {
    generateCoachReply?: typeof generateCoachReply;
    generatePracticeTurn?: typeof generatePracticeTurn;
    generatePracticeFeedback?: typeof generatePracticeFeedback;
    generateSessionRecap?: typeof generateSessionRecap;
    transcribeAudioClip?: typeof transcribeAudioClip;
    synthesizeCoachSpeech?: typeof synthesizeCoachSpeech;
  };
}

interface AuthedRequest extends Request {
  authUser?: StoredUserRecord;
}

const VALID_PLAN_IDS: BillingPlanId[] = ['rizz_voice_weekly', 'rizz_voice_monthly'];
const VALID_SCENARIO_IDS = new Set<string>([...PRACTICE_SCENARIOS.map((s) => s.id), 'custom']);
const VALID_GOAL_IDS = new Set<string>(ONBOARDING_GOALS.map((g) => g.id));
const VALID_FRICTION_IDS = new Set<string>(ONBOARDING_FRICTIONS.map((f) => f.id));

function sanitizeCustomScenario(raw: unknown): CustomPracticeScenarioInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 90) : '';
  const settingDescription =
    typeof obj.settingDescription === 'string' ? obj.settingDescription.trim().slice(0, 400) : '';
  const openingLine =
    typeof obj.openingLine === 'string' ? obj.openingLine.trim().slice(0, 240) : '';
  if (!title && !settingDescription) return undefined;
  return {
    title: title || 'Custom conversation',
    settingDescription: settingDescription || title,
    openingLine: openingLine || undefined,
  };
}

function isProductionBuild(): boolean {
  return process.env.NODE_ENV === 'production';
}

function isDevPreviewBillingEnabled(override?: boolean): boolean {
  if (typeof override === 'boolean') return override;
  // Production builds MUST NEVER silently activate a billing bypass.
  if (isProductionBuild()) {
    return false;
  }
  return process.env.PLAY_BILLING_ALLOW_DEV_PREVIEW !== 'false';
}

const SESSION_COOKIE_NAME = 'rizz_voice_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

function getCookieValue(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw || typeof raw !== 'string') return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const value = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

function setSessionCookie(res: Response, rawToken: string): void {
  const encoded = encodeURIComponent(rawToken);
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function passesCookieCsrfCheck(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  if (req.headers['x-requested-with'] === 'RizzVoice') {
    return true;
  }
  const origin = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (typeof origin === 'string' && expectedHost) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost === expectedHost) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function sanitizeTurns(raw: unknown): ConversationTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-40)
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t, idx): ConversationTurn => ({
      id: typeof t.id === 'string' ? t.id.slice(0, 64) : `turn_${idx}`,
      role: t.role === 'user' ? 'user' : t.role === 'roleplay' ? 'roleplay' : 'coach',
      text: typeof t.text === 'string' ? t.text.slice(0, 2000) : '',
      timestamp: typeof t.timestamp === 'string' ? t.timestamp : new Date().toISOString(),
    }))
    .filter((t) => t.text.length > 0);
}

export function createApiRouter(options: HandlerOptions): Router {
  const router = express.Router();
  const { store } = options;
  const ai = {
    generateCoachReply: options.aiOverrides?.generateCoachReply ?? generateCoachReply,
    generatePracticeTurn: options.aiOverrides?.generatePracticeTurn ?? generatePracticeTurn,
    generatePracticeFeedback: options.aiOverrides?.generatePracticeFeedback ?? generatePracticeFeedback,
    generateSessionRecap: options.aiOverrides?.generateSessionRecap ?? generateSessionRecap,
    transcribeAudioClip: options.aiOverrides?.transcribeAudioClip ?? transcribeAudioClip,
    synthesizeCoachSpeech: options.aiOverrides?.synthesizeCoachSpeech ?? synthesizeCoachSpeech,
  };

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const bearer = getBearerToken(req);
    let userId: string | null = null;

    if (bearer) {
      userId = store.verifyAuthToken(bearer);
    } else {
      const cookieToken = getCookieValue(req, SESSION_COOKIE_NAME);
      if (!cookieToken) {
        res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
        return;
      }
      if (!passesCookieCsrfCheck(req)) {
        res.status(403).json({ error: 'Cross-site request rejected.', code: 'CSRF_REJECTED' });
        return;
      }
      userId = store.verifyPersistentSession(cookieToken);
    }

    if (!userId) {
      res.status(401).json({ error: 'Session expired. Please sign in again.', code: 'AUTH_INVALID' });
      return;
    }
    const user = store.getUserById(userId);
    if (!user) {
      res.status(401).json({ error: 'Account not found.', code: 'AUTH_INVALID' });
      return;
    }
    req.authUser = user;
    next();
  };

  const requirePaidEntitlement = (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
      return;
    }
    const pub = store.toPublicUser(user);
    if (!pub.subscription.entitled) {
      res.status(402).json({
        error: 'An active Rizz Voice subscription is required for AI coaching.',
        code: 'SUBSCRIPTION_REQUIRED',
        subscription: pub.subscription,
      });
      return;
    }
    next();
  };

  // --- Health ---
  router.get('/health', (_req, res) => {
    res.json({ ok: true, app: 'Rizz Voice', packageName: ANDROID_APP_ID });
  });

  // --- Authentication Routes ---
  router.post('/auth/signup', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    const email = typeof body.email === 'string' ? body.email.trim().slice(0, 120) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const adultConfirmed = body.adultConfirmed === true;
    const termsAccepted = body.termsAccepted === true;

    if (!termsAccepted) {
      res.status(400).json({ error: 'You must agree to the Terms and Privacy Policy.', code: 'TERMS_REQUIRED' });
      return;
    }

    const created = store.createUser({
      name,
      email,
      password,
      adultConfirmed,
      termsAccepted,
      intensity: normalizeIntensity(body.intensity ?? body.profile),
    });

    if (!created.ok) {
      res.status(400).json({ error: created.error, code: 'SIGNUP_FAILED' });
      return;
    }

    const token = store.issueAuthToken(created.user.id);
    const persistent = store.createPersistentSession(created.user.id, SESSION_TTL_SECONDS);
    setSessionCookie(res, persistent.rawToken);
    res.status(201).json({
      token,
      user: store.toPublicUser(created.user),
      verificationRequired: !created.user.emailVerified,
    });
  });

  router.post('/auth/signin', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const user = store.getUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash, user.passwordSalt)) {
      res.status(401).json({ error: 'Invalid email or password.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    const token = store.issueAuthToken(user.id);
    const persistent = store.createPersistentSession(user.id, SESSION_TTL_SECONDS);
    setSessionCookie(res, persistent.rawToken);
    res.json({
      token,
      user: store.toPublicUser(user),
    });
  });

  router.post('/auth/signout', (req, res) => {
    const cookieToken = getCookieValue(req, SESSION_COOKIE_NAME);
    if (cookieToken) {
      store.revokePersistentSession(cookieToken);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get('/auth/session', (req, res) => {
    const bearer = getBearerToken(req);
    const userId = bearer
      ? store.verifyAuthToken(bearer)
      : (() => {
          const cookieToken = getCookieValue(req, SESSION_COOKIE_NAME);
          return cookieToken ? store.verifyPersistentSession(cookieToken) : null;
        })();
    if (!userId) {
      res.json({ authenticated: false, user: null });
      return;
    }
    const user = store.getUserById(userId);
    if (!user) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({ authenticated: true, user: store.toPublicUser(user) });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: store.toPublicUser(req.authUser!) });
  });

  router.post('/auth/verify-email', requireAuth, (req: AuthedRequest, res) => {
    const updated = store.updateUser(req.authUser!.id, (u) => {
      u.emailVerified = true;
    });
    res.json({ ok: true, user: store.toPublicUser(updated!) });
  });

  router.post('/auth/forgot-password', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    // Always return generic success to avoid email enumeration
    res.json({
      ok: true,
      message: 'If an account exists for that email, a password reset link has been sent.',
    });
  });

  router.post('/auth/update-password', requireAuth, (req: AuthedRequest, res) => {
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(newPassword, salt, 64).toString('hex');
    store.updateUser(req.authUser!.id, (u) => {
      u.passwordSalt = salt;
      u.passwordHash = hash;
    });
    store.revokeAllSessionsForUser(req.authUser!.id);
    const freshSession = store.createPersistentSession(req.authUser!.id, SESSION_TTL_SECONDS);
    setSessionCookie(res, freshSession.rawToken);
    res.json({ ok: true });
  });

  // --- Billing & Subscription Routes (accessible without active subscription) ---
  router.get('/billing/catalog', (_req, res) => {
    const devPreview = isDevPreviewBillingEnabled(options.allowDevPreviewBilling);
    const hasGooglePlayConfig = Boolean(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);

    let billingMode: BillingCatalogResponse['billingMode'] = 'store_unavailable';
    if (hasGooglePlayConfig) {
      billingMode = 'google_play';
    } else if (devPreview) {
      billingMode = 'developer_preview';
    }

    // Never fabricate fake Google Play prices when store pricing is unavailable.
    // In explicitly labeled developer preview mode, show honest preview labels.
    const catalog: BillingCatalogResponse = {
      billingMode,
      packageName: process.env.GOOGLE_PLAY_PACKAGE_NAME || ANDROID_APP_ID,
      dailyTurnLimit: DAILY_PAID_TURN_LIMIT,
      developerPreviewNotice:
        billingMode === 'developer_preview'
          ? 'Developer Preview Billing — Production Android builds load live localized prices from Google Play Billing.'
          : undefined,
      products: [
        {
          productId: 'rizz_voice_weekly',
          billingPeriod: 'weekly',
          title: 'Weekly',
          subtitle: 'Billed weekly · Unlimited sessions (5 min max per talk)',
          localizedPrice: billingMode === 'developer_preview' ? '$4.99' : null,
          currencyCode: billingMode === 'developer_preview' ? 'USD' : null,
          periodLabel: 'week',
          dailyTurnAllowance: DAILY_PAID_TURN_LIMIT,
          priceAvailable: billingMode === 'developer_preview',
        },
        {
          productId: 'rizz_voice_monthly',
          billingPeriod: 'monthly',
          title: 'Monthly',
          subtitle: 'Billed monthly · Unlimited sessions (5 min max per talk)',
          localizedPrice: billingMode === 'developer_preview' ? '$12.99' : null,
          currencyCode: billingMode === 'developer_preview' ? 'USD' : null,
          periodLabel: 'month',
          dailyTurnAllowance: DAILY_PAID_TURN_LIMIT,
          priceAvailable: billingMode === 'developer_preview',
        },
      ],
    };

    res.json(catalog);
  });

  router.get('/billing/entitlement', requireAuth, (req: AuthedRequest, res) => {
    const pub = store.toPublicUser(req.authUser!);
    res.json({
      entitled: pub.subscription.entitled,
      subscription: pub.subscription,
      usage: pub.usage,
    });
  });

  router.post('/billing/verify-purchase', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const planId = body.planId as BillingPlanId;
    const purchaseState =
      body.purchaseState === 'pending' || body.purchaseState === 'canceled'
        ? body.purchaseState
        : 'purchased';
    const purchaseToken =
      typeof body.purchaseToken === 'string' && body.purchaseToken.trim()
        ? body.purchaseToken.trim().slice(0, 256)
        : '';
    const requestedProvider =
      body.provider === 'google_play' ? 'google_play' : 'developer_preview';

    if (!VALID_PLAN_IDS.includes(planId)) {
      res.status(400).json({ error: 'Unsupported subscription product.', code: 'INVALID_PRODUCT' });
      return;
    }

    if (purchaseState === 'canceled') {
      res.json({
        ok: true,
        unlocked: false,
        status: 'canceled',
        message: 'Purchase canceled. Subscription is required to start coaching.',
        user: store.toPublicUser(req.authUser!),
      });
      return;
    }

    const devPreviewAllowed = isDevPreviewBillingEnabled(options.allowDevPreviewBilling);
    if (requestedProvider === 'developer_preview' && !devPreviewAllowed) {
      res.status(403).json({
        error: 'Developer preview billing verification is disabled in production builds.',
        code: 'BILLING_VERIFICATION_UNAVAILABLE',
      });
      return;
    }

    if (requestedProvider === 'google_play' && !process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
      res.status(503).json({
        error: 'Google Play Developer API server credentials are not configured.',
        code: 'PLAY_VERIFICATION_UNCONFIGURED',
      });
      return;
    }

    const resolvedToken =
      purchaseToken ||
      (requestedProvider === 'developer_preview'
        ? `devprev_${planId}_${req.authUser!.id}_${crypto.randomBytes(6).toString('hex')}`
        : '');

    if (!resolvedToken) {
      res.status(400).json({ error: 'Purchase token is required for verification.', code: 'MISSING_TOKEN' });
      return;
    }

    const result = store.applyPurchaseVerification({
      userId: req.authUser!.id,
      planId,
      purchaseToken: resolvedToken,
      purchaseState,
      provider: requestedProvider,
    });

    if (!result.ok) {
      res.status(409).json({ error: result.error, code: result.code });
      return;
    }

    res.json({
      ok: true,
      unlocked: result.unlocked,
      status: result.user.subscription.status,
      user: result.user,
    });
  });

  router.post('/billing/restore', requireAuth, (req: AuthedRequest, res) => {
    const purchaseToken =
      typeof req.body?.purchaseToken === 'string' && req.body.purchaseToken.trim()
        ? req.body.purchaseToken.trim()
        : undefined;

    const result = store.restorePurchasesForUser(req.authUser!.id, purchaseToken);
    if (!result.ok) {
      res.status(409).json({ error: result.error, code: result.code });
      return;
    }

    res.json({
      ok: true,
      restored: result.restored,
      user: result.user,
      message: result.restored
        ? 'Your active subscription has been restored to this account.'
        : 'No active Google Play subscription was found for this account.',
    });
  });

  // Verified subscription lifecycle handler (for RTDN webhook integration & dev preview verification)
  router.post('/billing/lifecycle', requireAuth, (req: AuthedRequest, res) => {
    const devPreviewAllowed = isDevPreviewBillingEnabled(options.allowDevPreviewBilling);
    if (!devPreviewAllowed) {
      res.status(403).json({
        error: 'Direct lifecycle simulation is disabled in production builds.',
        code: 'FORBIDDEN_IN_PRODUCTION',
      });
      return;
    }

    const event = req.body?.event;
    if (
      event !== 'cancel_renewal' &&
      event !== 'grace_period' &&
      event !== 'expire' &&
      event !== 'revoke' &&
      event !== 'refund' &&
      event !== 'renew'
    ) {
      res.status(400).json({ error: 'Invalid lifecycle event.' });
      return;
    }

    const updated = store.applySubscriptionLifecycle({
      userId: req.authUser!.id,
      event,
    });
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    res.json({ ok: true, user: updated });
  });

  // --- Protected AI Coaching & Live Token Routes (ALL server-enforced!) ---
  router.post('/live/token', requireAuth, requirePaidEntitlement, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const pub = store.toPublicUser(user);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode === 'practice' ? 'practice' : 'coaching';
    const scenarioId =
      mode === 'practice' && typeof body.scenarioId === 'string' && VALID_SCENARIO_IDS.has(body.scenarioId)
        ? (body.scenarioId as PracticeScenarioId)
        : undefined;

    // Never accept client-supplied system instructions; bind token strictly to verified user & server policy
    const intensity: CoachIntensity = normalizeIntensity(body.intensity ?? user.intensity);
    const subExpiresMs = pub.subscription.expiresAt ? Date.parse(pub.subscription.expiresAt) : Date.now() + 3600_000;
    const maxLifetimeSec = Math.max(
      10,
      Math.min(LIVE_TOKEN_TTL_SECONDS, Math.floor((subExpiresMs - Date.now()) / 1000))
    );

    const token = store.signToken(
      {
        typ: 'live',
        sub: user.id,
        intensity,
        mode,
        scenarioId: scenarioId ?? null,
      },
      maxLifetimeSec
    );

    res.json({
      token,
      expiresAt: new Date(Date.now() + maxLifetimeSec * 1000).toISOString(),
      wsPath: '/ws/live',
      intensity,
      mode,
      scenarioId,
      usage: pub.usage,
    });
  });

  router.post('/coach/turn', requireAuth, requirePaidEntitlement, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawText = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
    const audioMimeType = typeof body.audioMimeType === 'string' ? body.audioMimeType : 'audio/webm';
    const wantAudio = body.spokenReplies !== false && user.preferences.spokenReplies;
    const history = sanitizeTurns(body.history);

    if (!rawText && !audioBase64) {
      res.status(400).json({ error: 'Speak or type a message before sending.', code: 'EMPTY_INPUT' });
      return;
    }

    const quota = store.consumeDailyTurnAtomic(user.id);
    if (!quota.ok) {
      res.status(402).json({
        error: 'An active subscription is required to use AI coaching.',
        code: quota.code,
        usage: store.toPublicUser(user).usage,
      });
      return;
    }

    try {
      let userText = rawText;
      let inputChannel: 'voice' | 'text' = 'text';
      if (audioBase64) {
        inputChannel = 'voice';
        userText = await ai.transcribeAudioClip(audioBase64, audioMimeType);
        if (!userText) {
          res.status(400).json({
            error: "Couldn't hear speech clearly. Try recording again or switch to keyboard.",
            code: 'EMPTY_TRANSCRIPT',
            usage: store.toPublicUser(user).usage,
          });
          return;
        }
      }

      const intensity = normalizeIntensity(body.intensity ?? user.intensity);
      const reply = await ai.generateCoachReply({
        intensity,
        userMessage: userText,
        history,
        inputChannel,
        userContext: { name: user.name, onboardingProfile: user.onboardingProfile },
      });

      let speech: { base64Wav: string; mimeType: string } | null = null;
      if (wantAudio) {
        try {
          speech = await ai.synthesizeCoachSpeech(reply.reply, intensity);
        } catch {
          speech = null;
        }
      }

      res.json({
        userTranscript: userText,
        reply: reply.reply,
        expression: reply.expression,
        observation: reply.observation,
        improvement: reply.improvement,
        exampleLine: reply.exampleLine,
        audio: speech,
        usage: store.toPublicUser(user).usage,
      });
    } catch (err) {
      console.error('[Rizz Voice] /api/coach/turn error:', err instanceof Error ? err.message : err);
      res.status(503).json({
        error:
          err instanceof Error && err.message.includes('GEMINI_API_KEY')
            ? 'AI coaching service is not configured yet.'
            : "Couldn't get a reply right now. Your last message is still here.",
        code: 'PROVIDER_UNAVAILABLE',
        usage: store.toPublicUser(user).usage,
      });
    }
  });

  router.post('/practice/turn', requireAuth, requirePaidEntitlement, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scenarioId = typeof body.scenarioId === 'string' ? body.scenarioId : '';
    const customScenario = scenarioId === 'custom' ? sanitizeCustomScenario(body.customScenario) : undefined;
    const rawMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 1500) : '';
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
    const audioMimeType = typeof body.audioMimeType === 'string' ? body.audioMimeType : 'audio/webm';
    const history = sanitizeTurns(body.history);

    if (!VALID_SCENARIO_IDS.has(scenarioId)) {
      res.status(400).json({ error: 'Choose a valid practice scenario.' });
      return;
    }
    if (!rawMessage && !audioBase64) {
      res.status(400).json({ error: 'Enter or speak your response first.' });
      return;
    }

    const quota = store.consumeDailyTurnAtomic(user.id);
    if (!quota.ok) {
      res.status(402).json({
        error: 'An active subscription is required to practice conversations.',
        code: quota.code,
        usage: store.toPublicUser(user).usage,
      });
      return;
    }

    try {
      let userText = rawMessage;
      if (audioBase64 && !userText) {
        userText = await ai.transcribeAudioClip(audioBase64, audioMimeType);
        if (!userText) {
          res.status(400).json({
            error: "Couldn't hear speech clearly. Try speaking again or type your line.",
            code: 'EMPTY_TRANSCRIPT',
            usage: store.toPublicUser(user).usage,
          });
          return;
        }
      }

      const intensity = normalizeIntensity(body.intensity ?? user.intensity);
      const result = await ai.generatePracticeTurn({
        intensity,
        scenarioId: scenarioId as PracticeScenarioId,
        customScenario,
        userMessage: userText,
        history,
        userContext: { name: user.name, onboardingProfile: user.onboardingProfile },
      });
      const wantAudio = body.spokenReplies !== false && user.preferences.spokenReplies;
      let speech: { base64Wav: string; mimeType: string } | null = null;
      if (wantAudio) {
        try {
          speech = await ai.synthesizeCoachSpeech(result.roleplayLine, intensity);
        } catch {
          speech = null;
        }
      }

      res.json({
        userTranscript: userText,
        roleplayLine: result.roleplayLine,
        expression: result.expression,
        audio: speech,
        usage: store.toPublicUser(user).usage,
      });
    } catch (err) {
      console.error('[Rizz Voice] /api/practice/turn error:', err instanceof Error ? err.message : err);
      res.status(503).json({
        error:
          err instanceof Error && err.message.includes('GEMINI_API_KEY')
            ? 'AI practice service requires a configured API key.'
            : "Couldn't generate the practice reply. Try again in a moment.",
        code: 'PROVIDER_UNAVAILABLE',
        usage: store.toPublicUser(user).usage,
      });
    }
  });

  router.post('/practice/feedback', requireAuth, requirePaidEntitlement, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scenarioId = typeof body.scenarioId === 'string' ? body.scenarioId : '';
    const customScenario = scenarioId === 'custom' ? sanitizeCustomScenario(body.customScenario) : undefined;
    const history = sanitizeTurns(body.history);
    const inputChannel = body.inputChannel === 'voice' ? 'voice' : 'text';

    if (!VALID_SCENARIO_IDS.has(scenarioId)) {
      res.status(400).json({ error: 'Choose a valid practice scenario.' });
      return;
    }

    const quota = store.consumeDailyTurnAtomic(user.id);
    if (!quota.ok) {
      res.status(402).json({
        error: 'An active subscription is required for AI coaching feedback.',
        code: quota.code,
        usage: store.toPublicUser(user).usage,
      });
      return;
    }

    try {
      const intensity = normalizeIntensity(body.intensity ?? user.intensity);
      const result = await ai.generatePracticeFeedback({
        intensity,
        scenarioId: scenarioId as PracticeScenarioId,
        customScenario,
        history,
        inputChannel,
        userContext: { name: user.name, onboardingProfile: user.onboardingProfile },
      });
      res.json({
        feedback: result.feedback,
        expression: result.expression,
        usage: store.toPublicUser(user).usage,
      });
    } catch (err) {
      console.error('[Rizz Voice] /api/practice/feedback error:', err instanceof Error ? err.message : err);
      res.status(503).json({
        error:
          err instanceof Error && err.message.includes('GEMINI_API_KEY')
            ? 'AI coaching feedback requires a configured API key.'
            : "Couldn't generate coaching feedback right now. Try again.",
        code: 'PROVIDER_UNAVAILABLE',
        usage: store.toPublicUser(user).usage,
      });
    }
  });

  router.post('/sessions/recap', requireAuth, requirePaidEntitlement, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const turns = sanitizeTurns(body.turns);
    const mode = body.mode === 'practice' ? 'practice' : 'coaching';
    const scenarioId =
      typeof body.scenarioId === 'string' && VALID_SCENARIO_IDS.has(body.scenarioId)
        ? (body.scenarioId as PracticeScenarioId)
        : undefined;
    const customScenario = scenarioId === 'custom' ? sanitizeCustomScenario(body.customScenario) : undefined;

    try {
      const recap = await ai.generateSessionRecap({
        intensity: user.intensity,
        mode,
        scenarioId,
        customScenario,
        turns,
      });
      res.json({ recap });
    } catch {
      const userTurns = turns.filter((t) => t.role === 'user');
      const topic =
        scenarioId === 'custom' && customScenario?.title
          ? customScenario.title
          : scenarioId
            ? PRACTICE_SCENARIOS.find((s) => s.id === scenarioId)?.title ?? 'Practice session'
            : 'Voice coaching session';
      res.json({
        recap: {
          topic,
          whatHappened:
            userTurns.length > 0
              ? `You talked through "${userTurns[0].text.slice(0, 90)}" and practiced a clearer, calmer way to say it.`
              : 'You opened a quick session to check in with your coach.',
          conclusion:
            userTurns.length > 0
              ? 'Keep your next line short, honest, and grounded—then leave room for their answer.'
              : 'Next time, share one real situation out loud so we can sharpen your next move.',
          keep:
            userTurns.length > 0
              ? 'You put a real situation on the table instead of staying stuck in your head.'
              : 'You opened a session and got ready to practice.',
          improve:
            userTurns.length > 0
              ? 'Tighten your next opening into one clear sentence with room for their reply.'
              : 'Share at least one spoken or typed turn so your coach can give tailored feedback.',
          nextAttempt: 'Try one calm, direct line in your next practice round.',
          isShortSession: userTurns.length < 2,
        },
      });
    }
  });

  // --- Always-Accessible Account, Preferences, History, Export, Deletion, Reporting ---
  router.patch('/account/profile', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updated = store.updateUser(req.authUser!.id, (u) => {
      if (typeof body.name === 'string' && body.name.trim()) {
        u.name = body.name.trim().slice(0, 80);
      }
      if (body.intensity !== undefined || body.profile !== undefined) {
        const nextIntensity = normalizeIntensity(body.intensity ?? body.profile);
        u.intensity = nextIntensity;
        u.legacyProfile = INTENSITY_TO_LEGACY[nextIntensity];
      }
      if (typeof body.onboardingCompleted === 'boolean') {
        u.onboardingCompleted = body.onboardingCompleted;
      }
      if (body.onboardingProfile && typeof body.onboardingProfile === 'object') {
        const op = body.onboardingProfile as Record<string, unknown>;
        u.onboardingProfile = { ...(u.onboardingProfile ?? {}) };
        if (typeof op.goal === 'string' && VALID_GOAL_IDS.has(op.goal)) {
          u.onboardingProfile.goal = op.goal as OnboardingGoalId;
        }
        if (typeof op.friction === 'string' && VALID_FRICTION_IDS.has(op.friction)) {
          u.onboardingProfile.friction = op.friction as OnboardingFrictionId;
        }
      }
      if (body.preferences && typeof body.preferences === 'object') {
        const p = body.preferences as Record<string, unknown>;
        if (typeof p.spokenReplies === 'boolean') u.preferences.spokenReplies = p.spokenReplies;
        if (typeof p.captions === 'boolean') u.preferences.captions = p.captions;
        if (typeof p.reducedMotion === 'boolean') u.preferences.reducedMotion = p.reducedMotion;
        if (typeof p.saveTranscripts === 'boolean') u.preferences.saveTranscripts = p.saveTranscripts;
        if (typeof p.microphoneConsentGranted === 'boolean') {
          u.preferences.microphoneConsentGranted = p.microphoneConsentGranted;
        }
      }
    });

    res.json({ user: store.toPublicUser(updated!) });
  });

  router.get('/sessions', requireAuth, (req: AuthedRequest, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    let sessions = store.getSessionsForUser(req.authUser!.id);
    if (q) {
      sessions = sessions.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.summary.toLowerCase().includes(q) ||
          s.turns.some((t) => t.text.toLowerCase().includes(q))
      );
    }
    res.json({ sessions });
  });

  router.post('/sessions', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const turns = sanitizeTurns(body.turns);
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 120)
        : 'Coaching session';
    const summary =
      typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim().slice(0, 240)
        : turns[0]?.text.slice(0, 120) || 'Short conversation session.';

    const saved: SavedSession = {
      id: typeof body.id === 'string' && body.id.trim() ? body.id.slice(0, 64) : `sess_${crypto.randomUUID()}`,
      userId: user.id,
      title,
      summary,
      mode: body.mode === 'practice' ? 'practice' : 'coaching',
      scenarioId:
        typeof body.scenarioId === 'string' && VALID_SCENARIO_IDS.has(body.scenarioId)
          ? (body.scenarioId as PracticeScenarioId)
          : undefined,
      intensity: user.intensity,
      createdAt: new Date().toISOString(),
      turns: user.preferences.saveTranscripts ? turns : [],
      recap:
        body.recap && typeof body.recap === 'object'
          ? {
              topic: String((body.recap as Record<string, unknown>).topic ?? title).slice(0, 120),
              keep: String((body.recap as Record<string, unknown>).keep ?? '').slice(0, 300),
              improve: String((body.recap as Record<string, unknown>).improve ?? '').slice(0, 300),
              nextAttempt: String((body.recap as Record<string, unknown>).nextAttempt ?? '').slice(0, 300),
              isShortSession: Boolean((body.recap as Record<string, unknown>).isShortSession),
            }
          : undefined,
    };

    store.saveSession(saved);
    res.status(201).json({ session: saved });
  });

  router.delete('/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
    const removed = store.deleteSession(req.authUser!.id, String(req.params.id));
    if (!removed) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/sessions', requireAuth, (req: AuthedRequest, res) => {
    const count = store.deleteAllSessions(req.authUser!.id);
    res.json({ ok: true, deletedCount: count });
  });

  router.get('/account/export', requireAuth, (req: AuthedRequest, res) => {
    const payload = store.exportUserData(req.authUser!.id);
    if (!payload) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    res.json(payload);
  });

  router.post('/account/delete', requireAuth, (req: AuthedRequest, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmed = req.body?.confirmed === true;
    if (!confirmed) {
      res.status(400).json({ error: 'Please confirm that you understand deletion is permanent.' });
      return;
    }
    const result = store.deleteAccount(req.authUser!.id, password);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    clearSessionCookie(res);
    res.json({
      ok: true,
      note: 'Your Rizz Voice account and saved data have been deleted. Manage or cancel any active Google Play subscription directly in Google Play.',
    });
  });

  router.post('/reports', requireAuth, (req: AuthedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const category = typeof body.category === 'string' ? body.category.trim().slice(0, 80) : '';
    const excerpt = typeof body.excerpt === 'string' ? body.excerpt.trim().slice(0, 600) : '';
    const details = typeof body.details === 'string' ? body.details.trim().slice(0, 1000) : '';

    if (!category) {
      res.status(400).json({ error: 'Select an issue category before submitting.' });
      return;
    }

    const report = store.addReport({
      userId: req.authUser!.id,
      category,
      excerpt,
      details,
    });

    res.status(201).json({ ok: true, reportId: report.id });
  });

  return router;
}
