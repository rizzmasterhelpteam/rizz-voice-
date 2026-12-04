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
  UserProfile,
  SavedSession,
} from '../src/types.js';
import {
  ANDROID_APP_ID,
  DAILY_PAID_TURN_LIMIT,
  MAX_TALK_SESSION_SECONDS,
  normalizeIntensity,
  ONBOARDING_FRICTIONS,
  ONBOARDING_GOALS,
  PRACTICE_SCENARIOS,
} from '../src/lib/policy.js';
import { isUuid, testerExpiry, testerUsage, TESTER_DAILY_LIMIT, type ProfilePatch, type VoiceStore } from './supabase-store.js';
import {
  generateCoachReply,
  hasGeminiKey,
  mintLiveCredential,
  generatePracticeFeedback,
  generatePracticeTurn,
  generateSessionRecap,
  synthesizeCoachSpeech,
  transcribeAudioClip,
} from './gemini.js';

export interface HandlerOptions {
  store?: VoiceStore;
  geminiConfigured?: () => boolean;
  aiOverrides?: {
    mintLiveCredential?: typeof mintLiveCredential;
    generateCoachReply?: typeof generateCoachReply;
    generatePracticeTurn?: typeof generatePracticeTurn;
    generatePracticeFeedback?: typeof generatePracticeFeedback;
    generateSessionRecap?: typeof generateSessionRecap;
    transcribeAudioClip?: typeof transcribeAudioClip;
    synthesizeCoachSpeech?: typeof synthesizeCoachSpeech;
  };
}

interface AuthedRequest extends Request {
  authUser?: UserProfile;
}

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

function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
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
    mintLiveCredential: options.aiOverrides?.mintLiveCredential ?? mintLiveCredential,
    generateCoachReply: options.aiOverrides?.generateCoachReply ?? generateCoachReply,
    generatePracticeTurn: options.aiOverrides?.generatePracticeTurn ?? generatePracticeTurn,
    generatePracticeFeedback: options.aiOverrides?.generatePracticeFeedback ?? generatePracticeFeedback,
    generateSessionRecap: options.aiOverrides?.generateSessionRecap ?? generateSessionRecap,
    transcribeAudioClip: options.aiOverrides?.transcribeAudioClip ?? transcribeAudioClip,
    synthesizeCoachSpeech: options.aiOverrides?.synthesizeCoachSpeech ?? synthesizeCoachSpeech,
  };

  const requireAuth = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const bearer = getBearerToken(req);
    if (!bearer) {
      res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
      return;
    }
    if (!store) {
      res.status(503).json({ error: 'Account services are unavailable.', code: 'AUTH_UNAVAILABLE' });
      return;
    }
    const user = await store.authenticate(bearer);
    if (!user) {
      res.status(401).json({ error: 'Sign in to continue.', code: 'AUTH_INVALID' });
      return;
    }
    req.authUser = user;
    next();
  };

  const geminiConfigured = options.geminiConfigured ?? hasGeminiKey;
  const requireAiAccess = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser!;
    if (!testerExpiry(user)) {
      res.status(402).json({ error: 'An active subscription is required for AI coaching.', code: 'SUBSCRIPTION_REQUIRED' });
      return;
    }
    if (!geminiConfigured()) {
      res.status(503).json({ error: 'AI coaching is not available yet. Try again later.', code: 'PROVIDER_UNCONFIGURED' });
      return;
    }
    next();
  };

  async function reserve(user: UserProfile, res: Response) {
    if (!testerExpiry(user)) {
      res.status(402).json({ error: 'Your coaching access has expired.', code: 'SUBSCRIPTION_REQUIRED' });
      return null;
    }
    const count = await store!.reserveAi(user.id);
    if (count === null) {
      res.status(429).json({
        error: 'You’ve reached today’s coaching limit.', code: 'DAILY_QUOTA_EXHAUSTED',
        usage: testerUsage(TESTER_DAILY_LIMIT, true),
      });
      return null;
    }
    return testerUsage(count, true);
  }

  function acceptAudio(user: UserProfile, data: string, mimeType: string, res: Response): boolean {
    if (!user.preferences.microphoneConsentGranted) {
      res.status(403).json({ error: 'Allow microphone use in settings first.', code: 'MIC_CONSENT_REQUIRED' });
      return false;
    }
    if (data.length > 3_000_000 || !/^[a-z0-9+/]+={0,2}$/i.test(data) || !/^audio\/(webm|ogg|wav|mp4|mpeg|aac|flac|x-m4a)$/.test(mimeType)) {
      res.status(400).json({ error: 'The audio clip is invalid or too large.', code: 'INVALID_AUDIO' });
      return false;
    }
    return true;
  }

  router.get('/health', async (_req, res) => {
    const databaseReachable = await store?.health().catch(() => false) ?? false;
    res.status(databaseReachable ? 200 : 503).json({
      ok: databaseReachable, databaseReachable, geminiKeyPresent: geminiConfigured(),
    });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.authUser });
  });

  router.get('/billing/catalog', (_req, res) => {
    const catalog: BillingCatalogResponse = {
      billingMode: 'store_unavailable',
      packageName: process.env.GOOGLE_PLAY_PACKAGE_NAME || ANDROID_APP_ID,
      dailyTurnLimit: DAILY_PAID_TURN_LIMIT,
      products: [
        {
          productId: 'rizz_voice_weekly',
          billingPeriod: 'weekly',
          title: 'Weekly',
          subtitle: 'Billed weekly · Unlimited sessions (5 min max per talk)',
          localizedPrice: null,
          currencyCode: null,
          periodLabel: 'week',
          dailyTurnAllowance: DAILY_PAID_TURN_LIMIT,
          priceAvailable: false,
        },
        {
          productId: 'rizz_voice_monthly',
          billingPeriod: 'monthly',
          title: 'Monthly',
          subtitle: 'Billed monthly · Unlimited sessions (5 min max per talk)',
          localizedPrice: null,
          currencyCode: null,
          periodLabel: 'month',
          dailyTurnAllowance: DAILY_PAID_TURN_LIMIT,
          priceAvailable: false,
        },
      ],
    };

    res.json(catalog);
  });

  router.get('/billing/entitlement', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json({
      entitled: user.subscription.entitled, subscription: user.subscription,
      testerAccess: user.testerAccess,
      testerAccessExpiresAt: user.testerAccessExpiresAt, usage: user.usage,
    });
  });

  const billingUnavailable = (_req: Request, res: Response) => {
    res.status(503).json({ error: 'Google Play purchase verification is unavailable.', code: 'BILLING_VERIFICATION_UNAVAILABLE' });
  };
  router.post('/billing/verify-purchase', requireAuth, billingUnavailable);
  router.post('/billing/restore', requireAuth, billingUnavailable);
  router.post('/billing/lifecycle', requireAuth, (_req, res) => {
    res.status(403).json({ error: 'Billing simulation is disabled.', code: 'BILLING_SIMULATION_DISABLED' });
  });

  router.post('/live/token', requireAuth, requireAiAccess, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!user.preferences.microphoneConsentGranted) {
      res.status(403).json({ error: 'Allow microphone use in settings first.', code: 'MIC_CONSENT_REQUIRED' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode === 'practice' ? 'practice' : 'coaching';
    const scenarioId = typeof body.scenarioId === 'string' && VALID_SCENARIO_IDS.has(body.scenarioId)
      ? body.scenarioId as PracticeScenarioId : undefined;
    if (mode === 'practice' && !scenarioId) {
      res.status(400).json({ error: 'Choose a valid practice scenario.' });
      return;
    }
    const intensity = normalizeIntensity(body.intensity ?? user.intensity);
    const expiresAt = new Date(Math.min(Date.now() + MAX_TALK_SESSION_SECONDS * 1000, testerExpiry(user) ?? 0));
    if (expiresAt.getTime() - Date.now() < 5000) {
      res.status(402).json({ error: 'Your coaching access is about to expire.', code: 'SUBSCRIPTION_REQUIRED' });
      return;
    }
    const usage = await reserve(user, res);
    if (!usage) return;
    try {
      const token = await ai.mintLiveCredential({
        mode, scenarioId, intensity, expiresAt,
        customScenario: scenarioId === 'custom' ? sanitizeCustomScenario(body.customScenario) : undefined,
        userContext: { name: user.name, onboardingProfile: user.onboardingProfile },
      });
      res.json({ ...token, expiresAt: expiresAt.toISOString(), intensity, mode, scenarioId, usage });
    } catch {
      res.status(503).json({ error: 'Live voice couldn’t start. Try again or switch to keyboard.', code: 'PROVIDER_UNAVAILABLE', usage });
    }
  });

  router.post('/coach/turn', requireAuth, requireAiAccess, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawText = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
    const audioMimeType = typeof body.audioMimeType === 'string' ? body.audioMimeType.split(';')[0] : 'audio/webm';
    if (audioBase64 && !acceptAudio(user, audioBase64, audioMimeType, res)) return;
    const wantAudio = body.spokenReplies !== false && user.preferences.spokenReplies;
    const history = sanitizeTurns(body.history);

    if (!rawText && !audioBase64) {
      res.status(400).json({ error: 'Speak or type a message before sending.', code: 'EMPTY_INPUT' });
      return;
    }

    const usage = await reserve(user, res);
    if (!usage) return;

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
            usage,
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
        usage,
      });
    } catch {
      res.status(503).json({
        error: "Couldn't get a reply right now. Your last message is still here.",
        code: 'PROVIDER_UNAVAILABLE',
        usage,
      });
    }
  });

  router.post('/practice/turn', requireAuth, requireAiAccess, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scenarioId = typeof body.scenarioId === 'string' ? body.scenarioId : '';
    const customScenario = scenarioId === 'custom' ? sanitizeCustomScenario(body.customScenario) : undefined;
    const rawMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 1500) : '';
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
    const audioMimeType = typeof body.audioMimeType === 'string' ? body.audioMimeType.split(';')[0] : 'audio/webm';
    if (audioBase64 && !acceptAudio(user, audioBase64, audioMimeType, res)) return;
    const history = sanitizeTurns(body.history);

    if (!VALID_SCENARIO_IDS.has(scenarioId)) {
      res.status(400).json({ error: 'Choose a valid practice scenario.' });
      return;
    }
    if (!rawMessage && !audioBase64) {
      res.status(400).json({ error: 'Enter or speak your response first.' });
      return;
    }

    const usage = await reserve(user, res);
    if (!usage) return;

    try {
      let userText = rawMessage;
      if (audioBase64 && !userText) {
        userText = await ai.transcribeAudioClip(audioBase64, audioMimeType);
        if (!userText) {
          res.status(400).json({
            error: "Couldn't hear speech clearly. Try speaking again or type your line.",
            code: 'EMPTY_TRANSCRIPT',
            usage,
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
        usage,
      });
    } catch {
      res.status(503).json({
        error: "Couldn't generate the practice reply. Try again in a moment.",
        code: 'PROVIDER_UNAVAILABLE',
        usage,
      });
    }
  });

  router.post('/practice/feedback', requireAuth, requireAiAccess, async (req: AuthedRequest, res) => {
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

    const usage = await reserve(user, res);
    if (!usage) return;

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
        usage,
      });
    } catch {
      res.status(503).json({
        error: "Couldn't generate coaching feedback right now. Try again.",
        code: 'PROVIDER_UNAVAILABLE',
        usage,
      });
    }
  });

  router.post('/sessions/recap', requireAuth, requireAiAccess, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const turns = sanitizeTurns(body.turns);
    const mode = body.mode === 'practice' ? 'practice' : 'coaching';
    const scenarioId =
      typeof body.scenarioId === 'string' && VALID_SCENARIO_IDS.has(body.scenarioId)
        ? (body.scenarioId as PracticeScenarioId)
        : undefined;
    const customScenario = scenarioId === 'custom' ? sanitizeCustomScenario(body.customScenario) : undefined;

    const usage = await reserve(user, res);
    if (!usage) return;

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

  router.patch('/account/profile', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const changes: ProfilePatch = {};
    if (typeof body.name === 'string' && body.name.trim()) changes.name = body.name.trim().slice(0, 60);
    if (body.intensity !== undefined || body.profile !== undefined) changes.intensity = normalizeIntensity(body.intensity ?? body.profile);
    if (typeof body.onboardingCompleted === 'boolean') changes.onboardingCompleted = body.onboardingCompleted;
    if (body.onboardingProfile && typeof body.onboardingProfile === 'object') {
      const op = body.onboardingProfile as Record<string, unknown>;
      const accepted = { ...user.onboardingProfile };
      if (typeof op.goal === 'string' && VALID_GOAL_IDS.has(op.goal)) accepted.goal = op.goal as OnboardingGoalId;
      if (typeof op.friction === 'string' && VALID_FRICTION_IDS.has(op.friction)) accepted.friction = op.friction as OnboardingFrictionId;
      changes.onboardingProfile = accepted;
    }
    if (body.preferences && typeof body.preferences === 'object') changes.preferences = body.preferences as ProfilePatch['preferences'];
    res.json({ user: await store!.updateProfile(user, changes) });
  });

  router.get('/sessions', requireAuth, async (req: AuthedRequest, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    let sessions = await store!.listSessions(req.authUser!.id);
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

  router.post('/sessions', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const turns = sanitizeTurns(body.turns);
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : 'Coaching session';
    const summary =
      typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim().slice(0, 240)
        : turns[0]?.text.slice(0, 120) || 'Short conversation session.';

    const saved: SavedSession = {
      id: crypto.randomUUID(),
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
              whatHappened: String((body.recap as Record<string, unknown>).whatHappened ?? '').slice(0, 300),
              conclusion: String((body.recap as Record<string, unknown>).conclusion ?? '').slice(0, 300),
              keep: String((body.recap as Record<string, unknown>).keep ?? '').slice(0, 300),
              improve: String((body.recap as Record<string, unknown>).improve ?? '').slice(0, 300),
              nextAttempt: String((body.recap as Record<string, unknown>).nextAttempt ?? '').slice(0, 300),
              isShortSession: Boolean((body.recap as Record<string, unknown>).isShortSession),
            }
          : undefined,
    };

    const clientRef = typeof body.id === 'string' ? body.id.trim().slice(0, 64) || null : null;
    const session = await store!.saveSession(saved, clientRef);
    res.status(201).json({ session });
  });

  router.delete('/sessions/:id', requireAuth, async (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    const removed = isUuid(id) && await store!.deleteSessions(req.authUser!.id, id);
    if (!removed) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/sessions', requireAuth, async (req: AuthedRequest, res) => {
    const count = await store!.deleteSessions(req.authUser!.id);
    res.json({ ok: true, deletedCount: count });
  });

  router.get('/account/notes', requireAuth, async (req: AuthedRequest, res) => {
    res.json(await store!.getNotes(req.authUser!.id));
  });

  router.put('/account/notes', requireAuth, async (req: AuthedRequest, res) => {
    const note = req.body?.note;
    if (typeof note !== 'string' || note.length > 4000) {
      res.status(400).json({ error: 'Enter a note of at most 4,000 characters.', code: 'INVALID_NOTE' });
      return;
    }
    res.json(await store!.saveNotes(req.authUser!.id, note.trim()));
  });

  router.get('/account/export', requireAuth, async (req: AuthedRequest, res) => {
    res.json(await store!.exportData(req.authUser!));
  });

  router.post('/account/delete', requireAuth, async (req: AuthedRequest, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmed = req.body?.confirmed === true;
    if (!confirmed) {
      res.status(400).json({ error: 'Please confirm that you understand deletion is permanent.' });
      return;
    }
    if (!password || !(await store!.deleteAccount(req.authUser!, password))) {
      res.status(400).json({ error: 'The current password is incorrect.' });
      return;
    }
    res.json({
      ok: true,
      note: 'Your Rizz Voice account and saved data have been deleted. Manage or cancel any active Google Play subscription directly in Google Play.',
    });
  });

  router.post('/reports', requireAuth, async (req: AuthedRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const category = typeof body.category === 'string' ? body.category.trim().slice(0, 80) : '';
    const excerpt = typeof body.excerpt === 'string' ? body.excerpt.trim().slice(0, 600) : '';
    const details = typeof body.details === 'string' ? body.details.trim().slice(0, 1000) : '';

    if (!category) {
      res.status(400).json({ error: 'Select an issue category before submitting.' });
      return;
    }

    const reportId = await store!.addReport(req.authUser!.id, category, excerpt, details);
    if (!reportId) {
      res.status(429).json({ error: 'You’ve reached today’s reporting limit.', code: 'REPORT_QUOTA_EXHAUSTED' });
      return;
    }
    res.status(201).json({ ok: true, reportId });
  });

  return router;
}
