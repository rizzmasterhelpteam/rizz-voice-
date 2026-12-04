import type {
  AppTab,
  ConversationTurn,
  SavedSession,
  UserProfile,
} from '../types';
import { normalizeIntensity } from './policy';

const SNAPSHOT_KEY = 'rizz_voice_cached_snapshot_v1';
const LAST_EMAIL_KEY = 'rizz_voice_last_email_v1';
const COACH_DRAFT_PREFIX = 'rizz_voice_coach_draft_v1_';

export interface CachedAppSnapshot {
  user: UserProfile;
  sessions: SavedSession[];
  activeTab: AppTab;
  coachView: 'home' | 'mic_consent' | 'session';
  updatedAt: number;
}

export interface CachedCoachDraft {
  turns: ConversationTurn[];
  draftText: string;
  currentCaption: string;
  inputMode: 'voice' | 'keyboard';
  updatedAt: number;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Storage unavailable (private mode or restricted iframe)
  }
  return null;
}

/**
 * Strips any purchase token and fills defensive defaults before caching or hydrating a
 * non-sensitive UI snapshot locally. Auth tokens and passwords are NEVER stored in Web Storage.
 */
function sanitizeUserForCache(user: Partial<UserProfile>): UserProfile {
  const sub = user.subscription;
  const prefs = user.preferences;
  const usage = user.usage;
  return {
    id: typeof user.id === 'string' ? user.id : '',
    name: typeof user.name === 'string' && user.name.trim() ? user.name : 'Member',
    email: typeof user.email === 'string' ? user.email : '',
    emailVerified: Boolean(user.emailVerified),
    adultConfirmedAt: typeof user.adultConfirmedAt === 'string' ? user.adultConfirmedAt : null,
    termsAcceptedAt: typeof user.termsAcceptedAt === 'string' ? user.termsAcceptedAt : null,
    intensity: normalizeIntensity(user.intensity ?? user.legacyProfile),
    legacyProfile: user.legacyProfile,
    onboardingCompleted: Boolean(user.onboardingCompleted),
    onboardingProfile:
      user.onboardingProfile && typeof user.onboardingProfile === 'object'
        ? {
            goal: user.onboardingProfile.goal,
            friction: user.onboardingProfile.friction,
          }
        : undefined,
    preferences: {
      spokenReplies: prefs?.spokenReplies !== false,
      captions: prefs?.captions !== false,
      reducedMotion: Boolean(prefs?.reducedMotion),
      saveTranscripts: prefs?.saveTranscripts !== false,
      microphoneConsentGranted: Boolean(prefs?.microphoneConsentGranted),
    },
    testerAccess: user.testerAccess === true,
    testerAccessExpiresAt: user.testerAccessExpiresAt ?? null,
    subscription: {
      status: sub?.status ?? 'none',
      planId: sub?.planId ?? null,
      productTitle: sub?.productTitle ?? null,
      autoRenewing: Boolean(sub?.autoRenewing),
      expiresAt: sub?.expiresAt ?? null,
      graceEndsAt: sub?.graceEndsAt ?? null,
      purchaseToken: null,
      provider: sub?.provider ?? null,
      entitled: Boolean(sub?.entitled),
      verifiedAt: sub?.verifiedAt ?? null,
    },
    usage: {
      dateKey: typeof usage?.dateKey === 'string' ? usage.dateKey : '',
      usedToday: typeof usage?.usedToday === 'number' ? usage.usedToday : 0,
      dailyLimit: typeof usage?.dailyLimit === 'number' ? usage.dailyLimit : 0,
      remainingToday: typeof usage?.remainingToday === 'number' ? usage.remainingToday : 0,
    },
    createdAt: typeof user.createdAt === 'string' ? user.createdAt : new Date().toISOString(),
  };
}

export function saveCachedSessionSnapshot(snapshot: Omit<CachedAppSnapshot, 'updatedAt'>): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const safeSnapshot: CachedAppSnapshot = {
      user: sanitizeUserForCache(snapshot.user),
      sessions: Array.isArray(snapshot.sessions) ? snapshot.sessions.slice(0, 50) : [],
      activeTab: snapshot.activeTab,
      coachView: snapshot.coachView,
      updatedAt: Date.now(),
    };
    storage.setItem(SNAPSHOT_KEY, JSON.stringify(safeSnapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedSessionSnapshot(): CachedAppSnapshot | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedAppSnapshot>;
    if (!parsed || !parsed.user || typeof parsed.user.id !== 'string') return null;
    const validTabs: AppTab[] = ['talk', 'practice', 'sessions', 'you'];
    const activeTab: AppTab = validTabs.includes(parsed.activeTab as AppTab)
      ? (parsed.activeTab as AppTab)
      : 'talk';
    const coachView =
      parsed.coachView === 'session' || parsed.coachView === 'mic_consent'
        ? parsed.coachView
        : 'home';
    return {
      user: sanitizeUserForCache(parsed.user),
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      activeTab,
      coachView,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearCachedSessionSnapshot(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(SNAPSHOT_KEY);
  } catch {
    // ignore
  }
}

export function saveLastEmail(email: string): void {
  const storage = getStorage();
  if (!storage) return;
  const trimmed = email.trim();
  if (!trimmed) return;
  try {
    storage.setItem(LAST_EMAIL_KEY, trimmed);
  } catch {
    // ignore
  }
}

export function loadLastEmail(): string {
  const storage = getStorage();
  if (!storage) return '';
  try {
    return storage.getItem(LAST_EMAIL_KEY) || '';
  } catch {
    return '';
  }
}

export function clearLastEmail(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(LAST_EMAIL_KEY);
  } catch {
    // ignore
  }
}

export function saveCoachDraft(
  userId: string,
  draft: Omit<CachedCoachDraft, 'updatedAt'>,
  saveTranscripts: boolean
): void {
  const storage = getStorage();
  if (!storage || !userId) return;
  try {
    const payload: CachedCoachDraft = {
      turns: saveTranscripts ? draft.turns.slice(-40) : [],
      draftText: draft.draftText.slice(0, 2000),
      currentCaption: saveTranscripts ? draft.currentCaption.slice(0, 1000) : '',
      inputMode: draft.inputMode,
      updatedAt: Date.now(),
    };
    storage.setItem(`${COACH_DRAFT_PREFIX}${userId}`, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

export function loadCoachDraft(userId: string): CachedCoachDraft | null {
  const storage = getStorage();
  if (!storage || !userId) return null;
  try {
    const raw = storage.getItem(`${COACH_DRAFT_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCoachDraft>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      turns: Array.isArray(parsed.turns) ? parsed.turns : [],
      draftText: typeof parsed.draftText === 'string' ? parsed.draftText : '',
      currentCaption: typeof parsed.currentCaption === 'string' ? parsed.currentCaption : '',
      inputMode: parsed.inputMode === 'keyboard' ? 'keyboard' : 'voice',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearCoachDraft(userId: string): void {
  const storage = getStorage();
  if (!storage || !userId) return;
  try {
    storage.removeItem(`${COACH_DRAFT_PREFIX}${userId}`);
  } catch {
    // ignore
  }
}
