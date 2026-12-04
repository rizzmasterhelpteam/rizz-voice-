import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BillingPlanId,
  CoachIntensity,
  LegacyCoachProfile,
  OnboardingProfile,
  SavedSession,
  SubscriptionState,
  SubscriptionStatus,
  UserPreferences,
  UserProfile,
} from '../src/types';
import {
  computeDailyUsage,
  DAILY_PAID_TURN_LIMIT,
  getUtcDateKey,
  hasActiveEntitlement,
  INTENSITY_TO_LEGACY,
  normalizeIntensity,
} from '../src/lib/policy';

export interface StoredUserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  passwordSalt: string;
  emailVerified: boolean;
  adultConfirmedAt: string | null;
  termsAcceptedAt: string | null;
  intensity: CoachIntensity;
  legacyProfile?: LegacyCoachProfile;
  onboardingCompleted: boolean;
  onboardingProfile?: OnboardingProfile;
  preferences: UserPreferences;
  subscription: Omit<SubscriptionState, 'entitled'>;
  usageDateKey: string;
  usedToday: number;
  createdAt: string;
}

export interface ReportRecord {
  id: string;
  userId: string;
  category: string;
  excerpt: string;
  details: string;
  createdAt: string;
}

export interface PurchaseOwnershipRecord {
  purchaseToken: string;
  userId: string;
  planId: BillingPlanId;
  provider: 'google_play' | 'developer_preview';
  status: SubscriptionStatus;
  autoRenewing: boolean;
  expiresAt: string;
  graceEndsAt: string | null;
  verifiedAt: string;
}

export interface PersistedAuthSession {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

interface PersistedData {
  users: StoredUserRecord[];
  sessions: SavedSession[];
  reports: ReportRecord[];
  purchases: Record<string, PurchaseOwnershipRecord>;
  authSessions: PersistedAuthSession[];
}

const DEFAULT_PREFS: UserPreferences = {
  spokenReplies: true,
  captions: true,
  reducedMotion: false,
  saveTranscripts: true,
  microphoneConsentGranted: false,
};

export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { hash, salt: actualSalt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function planTitleForId(planId: BillingPlanId): string {
  return planId === 'rizz_voice_weekly' ? 'Rizz Voice Weekly' : 'Rizz Voice Monthly';
}

export function planDurationMs(planId: BillingPlanId): number {
  return planId === 'rizz_voice_weekly'
    ? 7 * 24 * 60 * 60 * 1000
    : 30 * 24 * 60 * 60 * 1000;
}

export class RizzVoiceStore {
  private data: PersistedData;
  private readonly filePath: string | null;
  private readonly signingSecret: string;

  constructor(options?: { filePath?: string | null; signingSecret?: string; seedDemoAccounts?: boolean }) {
    this.filePath = options?.filePath === undefined ? path.resolve(process.cwd(), 'data', 'rizz-voice-store.json') : options.filePath;
    this.signingSecret =
      options?.signingSecret ||
      process.env.SESSION_SECRET ||
      crypto.randomBytes(32).toString('hex');

    this.data = this.load();
    if ((options?.seedDemoAccounts ?? true) && this.data.users.length === 0) {
      this.seedInitialAccounts();
    }
  }

  private load(): PersistedData {
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedData>;
        return {
          users: Array.isArray(raw.users) ? raw.users : [],
          sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
          reports: Array.isArray(raw.reports) ? raw.reports : [],
          purchases: raw.purchases && typeof raw.purchases === 'object' ? raw.purchases : {},
          authSessions: Array.isArray(raw.authSessions) ? raw.authSessions : [],
        };
      } catch {
        // Fall through to clean state if persisted file is unreadable
      }
    }
    return { users: [], sessions: [], reports: [], purchases: {}, authSessions: [] };
  }

  private save(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private seedInitialAccounts(): void {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const expIso = new Date(now + 28 * 24 * 60 * 60 * 1000).toISOString();
    const dateKey = getUtcDateKey(now);

    const alexPass = hashPassword('RizzVoice2026!');
    const alexId = 'usr_alex_subscribed';
    const alexToken = 'gp_verified_alex_monthly_001';

    this.data.users.push({
      id: alexId,
      name: 'Alex',
      email: 'alex@example.com',
      passwordHash: alexPass.hash,
      passwordSalt: alexPass.salt,
      emailVerified: true,
      adultConfirmedAt: nowIso,
      termsAcceptedAt: nowIso,
      intensity: 'straight_talk',
      legacyProfile: 'straight',
      onboardingCompleted: true,
      preferences: { ...DEFAULT_PREFS, microphoneConsentGranted: true },
      subscription: {
        status: 'active',
        planId: 'rizz_voice_monthly',
        productTitle: 'Rizz Voice Monthly',
        autoRenewing: true,
        expiresAt: expIso,
        graceEndsAt: null,
        purchaseToken: alexToken,
        provider: 'developer_preview',
        verifiedAt: nowIso,
      },
      usageDateKey: dateKey,
      usedToday: 4,
      createdAt: new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString(),
    });

    this.data.purchases[alexToken] = {
      purchaseToken: alexToken,
      userId: alexId,
      planId: 'rizz_voice_monthly',
      provider: 'developer_preview',
      status: 'active',
      autoRenewing: true,
      expiresAt: expIso,
      graceEndsAt: null,
      verifiedAt: nowIso,
    };

    const unpaidPass = hashPassword('RizzVoice2026!');
    this.data.users.push({
      id: 'usr_sam_unpaid',
      name: 'Sam',
      email: 'sam@example.com',
      passwordHash: unpaidPass.hash,
      passwordSalt: unpaidPass.salt,
      emailVerified: true,
      adultConfirmedAt: nowIso,
      termsAcceptedAt: nowIso,
      intensity: 'straight_talk',
      legacyProfile: 'straight',
      onboardingCompleted: true,
      preferences: { ...DEFAULT_PREFS },
      subscription: {
        status: 'none',
        planId: null,
        productTitle: null,
        autoRenewing: false,
        expiresAt: null,
        graceEndsAt: null,
        purchaseToken: null,
        provider: null,
        verifiedAt: null,
      },
      usageDateKey: dateKey,
      usedToday: 0,
      createdAt: nowIso,
    });

    this.data.sessions.push(
      {
        id: 'sess_seed_1',
        userId: alexId,
        title: 'Starting a conversation',
        summary: 'How to break the ice without feeling awkward.',
        mode: 'coaching',
        intensity: 'straight_talk',
        createdAt: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
        turns: [
          {
            id: 't_1',
            role: 'user',
            text: 'How can I start a conversation with someone new without sounding rehearsed?',
            timestamp: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
          },
          {
            id: 't_2',
            role: 'coach',
            text: 'You are trying to plan a whole script before saying hello. Make one simple observation about the room, ask one light question, and let them answer. Try: "Hey, have you tried the cold brew here?"',
            timestamp: new Date(now - 3 * 60 * 60 * 1000 + 8000).toISOString(),
            expression: 'straight_talk',
          },
        ],
        recap: {
          topic: 'Starting a conversation',
          whatHappened:
            'You asked how to open a conversation without sounding rehearsed, and worked on replacing full scripts with one simple observation.',
          conclusion:
            'Lead with one grounded comment about the room and a light question, then pause so they can meet you halfway.',
          keep: 'You noticed where you tend to over-prepare before speaking.',
          improve: 'Open with one grounded observation instead of a scripted pitch.',
          nextAttempt: 'Try opening with: "Hey, is this your usual spot?"',
          isShortSession: false,
        },
      },
      {
        id: 'sess_seed_2',
        userId: alexId,
        title: 'Setting a boundary',
        summary: 'A clear and respectful way to set limits on last-minute plans.',
        mode: 'practice',
        scenarioId: 'set_boundary',
        intensity: 'straight_talk',
        createdAt: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
        turns: [
          {
            id: 't_3',
            role: 'roleplay',
            text: "Hey, I know it's late, can you just cancel tomorrow and come over instead?",
            timestamp: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
          },
          {
            id: 't_4',
            role: 'user',
            text: "I'm keeping my plans for tomorrow, but I'm free Thursday if you want to plan ahead.",
            timestamp: new Date(now - 26 * 60 * 60 * 1000 + 9000).toISOString(),
          },
          {
            id: 't_5',
            role: 'coach',
            text: 'Clean boundary without over-apologizing. You kept your plans and offered a clear alternative.',
            timestamp: new Date(now - 26 * 60 * 60 * 1000 + 15000).toISOString(),
            expression: 'encouraging',
          },
        ],
        recap: {
          topic: 'Setting a boundary',
          whatHappened:
            'You practiced turning down a last-minute late-night invite while keeping your next-day plans and offering Thursday instead.',
          conclusion:
            'Your limit was clear and calm with zero over-explaining—hold that exact line steady if they test it again.',
          keep: 'Clear limit with zero defensiveness or extra excuses.',
          improve: 'Hold steady if they push back a second time.',
          nextAttempt: 'Practice repeating your limit once calmly if tested.',
          isShortSession: false,
        },
      }
    );

    this.save();
  }

  public toPublicUser(record: StoredUserRecord, nowMs: number = Date.now()): UserProfile {
    const subscription: SubscriptionState = {
      ...record.subscription,
      entitled: false,
    };
    const entitled = hasActiveEntitlement(subscription, nowMs);
    subscription.entitled = entitled;
    if (
      !entitled &&
      (subscription.status === 'active' ||
        subscription.status === 'canceled_active' ||
        subscription.status === 'grace_period')
    ) {
      subscription.status = 'expired';
    }

    const usage = computeDailyUsage(entitled, record.usedToday, record.usageDateKey, nowMs);
    const normalizedIntensity = normalizeIntensity(record.intensity || record.legacyProfile);

    return {
      id: record.id,
      name: record.name,
      email: record.email,
      emailVerified: record.emailVerified,
      adultConfirmedAt: record.adultConfirmedAt,
      termsAcceptedAt: record.termsAcceptedAt,
      intensity: normalizedIntensity,
      legacyProfile: record.legacyProfile ?? INTENSITY_TO_LEGACY[normalizedIntensity],
      onboardingCompleted: record.onboardingCompleted,
      onboardingProfile: record.onboardingProfile,
      preferences: { ...DEFAULT_PREFS, ...record.preferences },
      subscription,
      usage,
      createdAt: record.createdAt,
    };
  }

  public signToken(payload: Record<string, unknown>, ttlSeconds: number): string {
    const body = {
      ...payload,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(body), 'utf-8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  public verifyToken<T extends Record<string, unknown>>(token: string): T | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expected = crypto
      .createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as T & {
        exp?: number;
      };
      if (typeof parsed.exp === 'number' && parsed.exp < Math.floor(Date.now() / 1000)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  public issueAuthToken(userId: string): string {
    return this.signToken({ typ: 'auth', sub: userId }, 7 * 24 * 60 * 60);
  }

  public verifyAuthToken(token: string): string | null {
    const payload = this.verifyToken<{ typ?: string; sub?: string }>(token);
    if (!payload || payload.typ !== 'auth' || typeof payload.sub !== 'string') return null;
    return payload.sub;
  }

  private hashSessionToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  public createPersistentSession(
    userId: string,
    ttlSeconds: number = 30 * 24 * 60 * 60
  ): { rawToken: string; expiresAt: string } {
    const nowMs = Date.now();
    // Prune expired sessions opportunistically
    this.data.authSessions = this.data.authSessions.filter(
      (s) => Date.parse(s.expiresAt) > nowMs
    );
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
    this.data.authSessions.push({
      tokenHash: this.hashSessionToken(rawToken),
      userId,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt,
    });
    // Keep at most 10 active sessions per user
    const userSessions = this.data.authSessions.filter((s) => s.userId === userId);
    if (userSessions.length > 10) {
      const oldestHash = userSessions[0].tokenHash;
      this.data.authSessions = this.data.authSessions.filter((s) => s.tokenHash !== oldestHash);
    }
    this.save();
    return { rawToken, expiresAt };
  }

  public verifyPersistentSession(rawToken: string, nowMs: number = Date.now()): string | null {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 16) return null;
    const candidateBuf = Buffer.from(this.hashSessionToken(rawToken), 'hex');
    for (const session of this.data.authSessions) {
      if (Date.parse(session.expiresAt) <= nowMs) continue;
      const storedBuf = Buffer.from(session.tokenHash, 'hex');
      if (
        storedBuf.length === candidateBuf.length &&
        crypto.timingSafeEqual(storedBuf, candidateBuf)
      ) {
        return session.userId;
      }
    }
    return null;
  }

  public revokePersistentSession(rawToken: string): void {
    if (!rawToken) return;
    const targetHash = this.hashSessionToken(rawToken);
    const before = this.data.authSessions.length;
    this.data.authSessions = this.data.authSessions.filter((s) => s.tokenHash !== targetHash);
    if (this.data.authSessions.length !== before) {
      this.save();
    }
  }

  public revokeAllSessionsForUser(userId: string): void {
    const before = this.data.authSessions.length;
    this.data.authSessions = this.data.authSessions.filter((s) => s.userId !== userId);
    if (this.data.authSessions.length !== before) {
      this.save();
    }
  }

  public getUserById(userId: string): StoredUserRecord | undefined {
    return this.data.users.find((u) => u.id === userId);
  }

  public getUserByEmail(email: string): StoredUserRecord | undefined {
    const norm = email.trim().toLowerCase();
    return this.data.users.find((u) => u.email.toLowerCase() === norm);
  }

  public createUser(params: {
    name: string;
    email: string;
    password: string;
    adultConfirmed: boolean;
    termsAccepted: boolean;
    intensity?: CoachIntensity | LegacyCoachProfile;
  }): { ok: true; user: StoredUserRecord } | { ok: false; error: string } {
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return { ok: false, error: 'Enter a valid email address.' };
    }
    if (params.password.length < 8) {
      return { ok: false, error: 'Password must be at least 8 characters.' };
    }
    if (this.getUserByEmail(email)) {
      return { ok: false, error: 'An account with this email already exists.' };
    }
    const nowIso = new Date().toISOString();
    const { hash, salt } = hashPassword(params.password);
    const intensity = normalizeIntensity(params.intensity);

    const record: StoredUserRecord = {
      id: `usr_${crypto.randomUUID()}`,
      name: params.name.trim() || email.split('@')[0],
      email,
      passwordHash: hash,
      passwordSalt: salt,
      emailVerified: false,
      adultConfirmedAt: params.adultConfirmed ? nowIso : null,
      termsAcceptedAt: params.termsAccepted ? nowIso : null,
      intensity,
      legacyProfile: INTENSITY_TO_LEGACY[intensity],
      onboardingCompleted: false,
      preferences: { ...DEFAULT_PREFS },
      subscription: {
        status: 'none',
        planId: null,
        productTitle: null,
        autoRenewing: false,
        expiresAt: null,
        graceEndsAt: null,
        purchaseToken: null,
        provider: null,
        verifiedAt: null,
      },
      usageDateKey: getUtcDateKey(),
      usedToday: 0,
      createdAt: nowIso,
    };

    this.data.users.push(record);
    this.save();
    return { ok: true, user: record };
  }

  public updateUser(
    userId: string,
    mutator: (user: StoredUserRecord) => void
  ): StoredUserRecord | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    mutator(user);
    this.save();
    return user;
  }

  /**
   * Atomically checks paid entitlement and records usage (unlimited sessions for subscribed users; 5 min max per talk).
   */
  public consumeDailyTurnAtomic(
    userId: string,
    nowMs: number = Date.now()
  ):
    | { ok: true; usedToday: number; remainingToday: number; dailyLimit: number; unlimited: boolean }
    | { ok: false; code: 'USER_NOT_FOUND' | 'SUBSCRIPTION_REQUIRED' | 'DAILY_QUOTA_EXHAUSTED'; dailyLimit: number; usedToday: number } {
    const user = this.getUserById(userId);
    if (!user) {
      return { ok: false, code: 'USER_NOT_FOUND', dailyLimit: 0, usedToday: 0 };
    }

    const pub = this.toPublicUser(user, nowMs);
    if (!pub.subscription.entitled) {
      return {
        ok: false,
        code: 'SUBSCRIPTION_REQUIRED',
        dailyLimit: 0,
        usedToday: pub.usage.usedToday,
      };
    }

    const dateKey = getUtcDateKey(nowMs);
    if (user.usageDateKey !== dateKey) {
      user.usageDateKey = dateKey;
      user.usedToday = 0;
    }

    user.usedToday += 1;
    this.save();
    return {
      ok: true,
      usedToday: user.usedToday,
      remainingToday: -1,
      dailyLimit: DAILY_PAID_TURN_LIMIT,
      unlimited: true,
    };
  }

  /**
   * Records a verified or pending/canceled Google Play purchase, strictly bound to the authenticated userId.
   */
  public applyPurchaseVerification(params: {
    userId: string;
    planId: BillingPlanId;
    purchaseToken: string;
    purchaseState: 'purchased' | 'pending' | 'canceled';
    provider: 'google_play' | 'developer_preview';
    nowMs?: number;
  }): { ok: true; user: UserProfile; unlocked: boolean } | { ok: false; error: string; code: string } {
    const nowMs = params.nowMs ?? Date.now();
    const user = this.getUserById(params.userId);
    if (!user) {
      return { ok: false, error: 'Account not found.', code: 'NOT_FOUND' };
    }

    if (params.purchaseState === 'canceled') {
      return {
        ok: true,
        user: this.toPublicUser(user, nowMs),
        unlocked: false,
      };
    }

    const existingOwner = this.data.purchases[params.purchaseToken];
    if (existingOwner && existingOwner.userId !== params.userId) {
      return {
        ok: false,
        error: 'This purchase is already linked to a different Rizz Voice account.',
        code: 'PURCHASE_BOUND_TO_OTHER_ACCOUNT',
      };
    }

    const nowIso = new Date(nowMs).toISOString();

    if (params.purchaseState === 'pending') {
      // Pending purchases NEVER unlock entitlement
      user.subscription = {
        status: 'pending',
        planId: params.planId,
        productTitle: planTitleForId(params.planId),
        autoRenewing: false,
        expiresAt: null,
        graceEndsAt: null,
        purchaseToken: params.purchaseToken,
        provider: params.provider,
        verifiedAt: nowIso,
      };
      this.data.purchases[params.purchaseToken] = {
        purchaseToken: params.purchaseToken,
        userId: params.userId,
        planId: params.planId,
        provider: params.provider,
        status: 'pending',
        autoRenewing: false,
        expiresAt: nowIso,
        graceEndsAt: null,
        verifiedAt: nowIso,
      };
      this.save();
      return {
        ok: true,
        user: this.toPublicUser(user, nowMs),
        unlocked: false,
      };
    }

    const expiresAt = new Date(nowMs + planDurationMs(params.planId)).toISOString();
    user.subscription = {
      status: 'active',
      planId: params.planId,
      productTitle: planTitleForId(params.planId),
      autoRenewing: true,
      expiresAt,
      graceEndsAt: null,
      purchaseToken: params.purchaseToken,
      provider: params.provider,
      verifiedAt: nowIso,
    };

    this.data.purchases[params.purchaseToken] = {
      purchaseToken: params.purchaseToken,
      userId: params.userId,
      planId: params.planId,
      provider: params.provider,
      status: 'active',
      autoRenewing: true,
      expiresAt,
      graceEndsAt: null,
      verifiedAt: nowIso,
    };

    this.save();
    return {
      ok: true,
      user: this.toPublicUser(user, nowMs),
      unlocked: true,
    };
  }

  /**
   * Restores purchases owned by this authenticated account (or matching a verified token bound to this account).
   */
  public restorePurchasesForUser(
    userId: string,
    purchaseToken?: string,
    nowMs: number = Date.now()
  ): { ok: true; restored: boolean; user: UserProfile } | { ok: false; error: string; code: string } {
    const user = this.getUserById(userId);
    if (!user) return { ok: false, error: 'Account not found.', code: 'NOT_FOUND' };

    if (purchaseToken) {
      const owned = this.data.purchases[purchaseToken];
      if (!owned) {
        return { ok: true, restored: false, user: this.toPublicUser(user, nowMs) };
      }
      if (owned.userId !== userId) {
        return {
          ok: false,
          error: 'This Google Play subscription belongs to another account.',
          code: 'PURCHASE_BOUND_TO_OTHER_ACCOUNT',
        };
      }
      user.subscription = {
        status: owned.status,
        planId: owned.planId,
        productTitle: planTitleForId(owned.planId),
        autoRenewing: owned.autoRenewing,
        expiresAt: owned.expiresAt,
        graceEndsAt: owned.graceEndsAt,
        purchaseToken: owned.purchaseToken,
        provider: owned.provider,
        verifiedAt: new Date(nowMs).toISOString(),
      };
      this.save();
      const pub = this.toPublicUser(user, nowMs);
      return { ok: true, restored: pub.subscription.entitled, user: pub };
    }

    // Look for any active/entitled purchase already associated with this authenticated account
    const matching = Object.values(this.data.purchases)
      .filter((p) => p.userId === userId)
      .sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt));

    const valid = matching.find((p) =>
      hasActiveEntitlement(
        {
          status: p.status,
          planId: p.planId,
          productTitle: planTitleForId(p.planId),
          autoRenewing: p.autoRenewing,
          expiresAt: p.expiresAt,
          graceEndsAt: p.graceEndsAt,
          purchaseToken: p.purchaseToken,
          provider: p.provider,
          verifiedAt: p.verifiedAt,
          entitled: false,
        },
        nowMs
      )
    );

    if (!valid) {
      return { ok: true, restored: false, user: this.toPublicUser(user, nowMs) };
    }

    user.subscription = {
      status: valid.status,
      planId: valid.planId,
      productTitle: planTitleForId(valid.planId),
      autoRenewing: valid.autoRenewing,
      expiresAt: valid.expiresAt,
      graceEndsAt: valid.graceEndsAt,
      purchaseToken: valid.purchaseToken,
      provider: valid.provider,
      verifiedAt: new Date(nowMs).toISOString(),
    };
    this.save();
    return { ok: true, restored: true, user: this.toPublicUser(user, nowMs) };
  }

  /**
   * Applies verified Google Play subscription lifecycle transitions (RTDN / renewal / cancellation / grace / expiry / revocation / refund).
   */
  public applySubscriptionLifecycle(params: {
    userId: string;
    event: 'cancel_renewal' | 'grace_period' | 'expire' | 'revoke' | 'refund' | 'renew';
    nowMs?: number;
  }): UserProfile | null {
    const nowMs = params.nowMs ?? Date.now();
    const user = this.getUserById(params.userId);
    if (!user) return null;

    const token = user.subscription.purchaseToken;
    const nowIso = new Date(nowMs).toISOString();

    if (params.event === 'cancel_renewal') {
      // Retain valid access until the verified paid period ends!
      if (hasActiveEntitlement({ ...user.subscription, entitled: false }, nowMs)) {
        user.subscription.status = 'canceled_active';
        user.subscription.autoRenewing = false;
        user.subscription.verifiedAt = nowIso;
      }
    } else if (params.event === 'grace_period') {
      user.subscription.status = 'grace_period';
      user.subscription.graceEndsAt = new Date(nowMs + 3 * 24 * 60 * 60 * 1000).toISOString();
      user.subscription.verifiedAt = nowIso;
    } else if (params.event === 'expire') {
      user.subscription.status = 'expired';
      user.subscription.autoRenewing = false;
      user.subscription.expiresAt = new Date(nowMs - 1000).toISOString();
      user.subscription.graceEndsAt = null;
      user.subscription.verifiedAt = nowIso;
    } else if (params.event === 'revoke') {
      user.subscription.status = 'revoked';
      user.subscription.autoRenewing = false;
      user.subscription.expiresAt = new Date(nowMs - 1000).toISOString();
      user.subscription.graceEndsAt = null;
      user.subscription.verifiedAt = nowIso;
    } else if (params.event === 'refund') {
      user.subscription.status = 'refunded';
      user.subscription.autoRenewing = false;
      user.subscription.expiresAt = new Date(nowMs - 1000).toISOString();
      user.subscription.graceEndsAt = null;
      user.subscription.verifiedAt = nowIso;
    } else if (params.event === 'renew' && user.subscription.planId) {
      user.subscription.status = 'active';
      user.subscription.autoRenewing = true;
      user.subscription.expiresAt = new Date(nowMs + planDurationMs(user.subscription.planId)).toISOString();
      user.subscription.graceEndsAt = null;
      user.subscription.verifiedAt = nowIso;
    }

    if (token && this.data.purchases[token]) {
      this.data.purchases[token].status = user.subscription.status;
      this.data.purchases[token].autoRenewing = user.subscription.autoRenewing;
      this.data.purchases[token].expiresAt = user.subscription.expiresAt ?? nowIso;
      this.data.purchases[token].graceEndsAt = user.subscription.graceEndsAt;
      this.data.purchases[token].verifiedAt = nowIso;
    }

    this.save();
    return this.toPublicUser(user, nowMs);
  }

  public getSessionsForUser(userId: string): SavedSession[] {
    return this.data.sessions
      .filter((s) => s.userId === userId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  public saveSession(session: SavedSession): SavedSession {
    const existingIdx = this.data.sessions.findIndex(
      (s) => s.id === session.id && s.userId === session.userId
    );
    if (existingIdx >= 0) {
      this.data.sessions[existingIdx] = session;
    } else {
      this.data.sessions.unshift(session);
    }
    this.save();
    return session;
  }

  public deleteSession(userId: string, sessionId: string): boolean {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter(
      (s) => !(s.id === sessionId && s.userId === userId)
    );
    const changed = this.data.sessions.length !== before;
    if (changed) this.save();
    return changed;
  }

  public deleteAllSessions(userId: string): number {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
    const removed = before - this.data.sessions.length;
    if (removed > 0) this.save();
    return removed;
  }

  public addReport(report: Omit<ReportRecord, 'id' | 'createdAt'>): ReportRecord {
    const rec: ReportRecord = {
      ...report,
      id: `rep_${crypto.randomUUID()}`,
      createdAt: new Date().toISOString(),
    };
    this.data.reports.unshift(rec);
    this.save();
    return rec;
  }

  public exportUserData(userId: string): Record<string, unknown> | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    return {
      exportedAt: new Date().toISOString(),
      app: 'Rizz Voice',
      account: this.toPublicUser(user),
      sessions: this.getSessionsForUser(userId),
      reports: this.data.reports.filter((r) => r.userId === userId),
    };
  }

  public deleteAccount(userId: string, password: string): { ok: true } | { ok: false; error: string } {
    const user = this.getUserById(userId);
    if (!user) return { ok: false, error: 'Account not found.' };
    if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) {
      return { ok: false, error: 'Password does not match.' };
    }
    this.data.users = this.data.users.filter((u) => u.id !== userId);
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
    this.data.reports = this.data.reports.filter((r) => r.userId !== userId);
    this.data.authSessions = this.data.authSessions.filter((s) => s.userId !== userId);
    for (const [token, rec] of Object.entries(this.data.purchases)) {
      if (rec.userId === userId) delete this.data.purchases[token];
    }
    this.save();
    return { ok: true };
  }
}
