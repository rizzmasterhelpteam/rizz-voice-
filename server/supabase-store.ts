import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { SavedSession, UserNotes, UserPreferences, UserProfile } from '../src/types.js';
import { getUtcDateKey, INTENSITY_TO_LEGACY, normalizeIntensity } from '../src/lib/policy.js';

export const TESTER_DAILY_LIMIT = 30;
export const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function testerExpiry(user: Pick<UserProfile, 'id' | 'emailVerified'>, env: NodeJS.ProcessEnv = process.env, now = Date.now()): number | null {
  const tester = env.AI_TESTER_USER_ID?.trim() ?? '';
  if (!user.emailVerified || !isUuid(tester) || tester.toLowerCase() !== user.id) return null;
  const config = env.AI_TESTER_EXPIRES_AT?.trim();
  if (!config) return Infinity;
  const expiry = Date.parse(config);
  return expiry > now ? expiry : null;
}

export function testerUsage(count: number, enabled: boolean) {
  const dailyLimit = enabled ? TESTER_DAILY_LIMIT : 0;
  return { dateKey: getUtcDateKey(), usedToday: count, dailyLimit, remainingToday: Math.max(0, dailyLimit - count) };
}

interface ProfileRow {
  user_id: string;
  display_name: string;
  coach: string;
  save_transcripts: boolean;
  spoken_replies: boolean;
  voice_consent: boolean;
  age_confirmed: boolean;
  terms_version: string | null;
  accepted_at: string | null;
  captions: boolean;
  reduced_motion: boolean;
  onboarding_completed: boolean;
  onboarding_profile: UserProfile['onboardingProfile'];
}

interface SessionRow {
  id: string;
  user_id: string;
  title: string;
  summary: string;
  mode: 'advice' | 'practice';
  coach: string;
  app_scenario: SavedSession['scenarioId'];
  messages: SavedSession['turns'];
  recap: SavedSession['recap'];
  created_at: string;
}

const preferenceColumns = {
  spokenReplies: 'spoken_replies',
  captions: 'captions',
  reducedMotion: 'reduced_motion',
  saveTranscripts: 'save_transcripts',
  microphoneConsentGranted: 'voice_consent',
} as const;

export type ProfilePatch = Pick<Partial<UserProfile>, 'name' | 'intensity' | 'onboardingCompleted' | 'onboardingProfile'> & {
  preferences?: Partial<UserPreferences>;
};

function sessionFromRow(row: SessionRow): SavedSession {
  return {
    id: row.id, userId: row.user_id, title: row.title, summary: row.summary,
    mode: row.mode === 'practice' ? 'practice' : 'coaching',
    intensity: normalizeIntensity(row.coach), scenarioId: row.app_scenario ?? undefined,
    turns: row.messages, recap: row.recap ?? undefined, createdAt: row.created_at,
  };
}

const noSubscription: UserProfile['subscription'] = {
  status: 'none', planId: null, productTitle: null, autoRenewing: false,
  expiresAt: null, graceEndsAt: null, purchaseToken: null, provider: null, entitled: false, verifiedAt: null,
};

export interface VoiceStore {
  health(): Promise<boolean>;
  authenticate(token: string): Promise<UserProfile | null>;
  updateProfile(user: UserProfile, patch: ProfilePatch): Promise<UserProfile>;
  reserveAi(userId: string): Promise<number | null>;
  listSessions(userId: string): Promise<SavedSession[]>;
  saveSession(session: SavedSession, clientRef: string | null): Promise<SavedSession>;
  deleteSessions(userId: string, id?: string): Promise<number>;
  getNotes(userId: string): Promise<UserNotes>;
  saveNotes(userId: string, note: string): Promise<UserNotes>;
  exportData(user: UserProfile): Promise<Record<string, unknown>>;
  deleteAccount(user: UserProfile, password: string): Promise<boolean>;
  addReport(userId: string, category: string, excerpt: string, details: string): Promise<string | null>;
}

export function createSupabaseStore(env: NodeJS.ProcessEnv = process.env): VoiceStore | undefined {
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !key) return undefined;
  return new SupabaseVoiceStore(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }), url, key);
}

class SupabaseVoiceStore implements VoiceStore {
  constructor(private readonly db: SupabaseClient, private readonly url: string, private readonly secret: string) {}

  async health(): Promise<boolean> {
    const { error } = await this.db.from('voice_profiles').select('onboarding_completed').limit(1).abortSignal(AbortSignal.timeout(4000));
    return !error;
  }

  async authenticate(token: string): Promise<UserProfile | null> {
    const { data: { user }, error } = await this.db.auth.getUser(token);
    if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) {
      throw new Error('Supabase Auth is unavailable', { cause: error });
    }
    if (error || !user?.email_confirmed_at || user.is_anonymous) return null;

    // Only extract the session ID after Supabase has verified the complete token.
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { session_id?: string };
    if (!claims.session_id || !isUuid(claims.session_id)) return null;
    const active = await this.db.rpc('voice_session_active', { p_user: user.id, p_session: claims.session_id });
    if (active.error) throw active.error;
    return active.data === true ? this.loadProfile(user) : null;
  }

  private async loadProfile(user: User): Promise<UserProfile> {
    const existing = await this.db.from('voice_profiles').select('*').eq('user_id', user.id).maybeSingle();
    if (existing.error) throw existing.error;
    let row = existing.data as ProfileRow | null;
    if (!row) {
      const meta = user.user_metadata;
      const name = typeof meta.display_name === 'string' ? meta.display_name.trim().slice(0, 60) : '';
      const inserted = await this.db.from('voice_profiles').upsert({
        user_id: user.id,
        display_name: name || 'Member',
        coach: INTENSITY_TO_LEGACY[normalizeIntensity(meta.intensity)],
        age_confirmed: meta.adult_confirmed === true,
        terms_version: meta.terms_accepted === true ? 'v1' : null,
        accepted_at: meta.terms_accepted === true ? user.created_at : null,
      }, { onConflict: 'user_id', ignoreDuplicates: true });
      if (inserted.error) throw inserted.error;
      const profile = await this.db.from('voice_profiles').select('*').eq('user_id', user.id).single();
      if (profile.error) throw profile.error;
      row = profile.data as ProfileRow;
    }
    const usage = await this.db.from('voice_usage').select('turns').eq('user_id', user.id).eq('day', getUtcDateKey()).maybeSingle();
    if (usage.error) throw usage.error;
    return this.publicProfile(row, {
      id: user.id, email: user.email ?? '', emailVerified: true, createdAt: user.created_at,
    }, usage.data?.turns ?? 0);
  }

  private publicProfile(row: ProfileRow, user: Pick<UserProfile, 'id' | 'email' | 'emailVerified' | 'createdAt'>, count: number): UserProfile {
    const expiry = testerExpiry(user);
    const intensity = normalizeIntensity(row.coach);
    return {
      ...user, name: row.display_name, intensity, legacyProfile: INTENSITY_TO_LEGACY[intensity],
      adultConfirmedAt: row.age_confirmed ? row.accepted_at : null, termsAcceptedAt: row.accepted_at,
      onboardingCompleted: row.onboarding_completed, onboardingProfile: row.onboarding_profile ?? undefined,
      preferences: {
        spokenReplies: row.spoken_replies, captions: row.captions, reducedMotion: row.reduced_motion,
        saveTranscripts: row.save_transcripts, microphoneConsentGranted: row.voice_consent,
      },
      subscription: { ...noSubscription },
      testerAccess: expiry !== null,
      testerAccessExpiresAt: expiry !== null && Number.isFinite(expiry) ? new Date(expiry).toISOString() : null,
      usage: testerUsage(count, expiry !== null),
    };
  }

  async updateProfile(user: UserProfile, patch: ProfilePatch): Promise<UserProfile> {
    const changes: Partial<ProfileRow> = {};
    if (patch.name !== undefined) changes.display_name = patch.name;
    if (patch.intensity !== undefined) changes.coach = INTENSITY_TO_LEGACY[patch.intensity];
    if (patch.onboardingCompleted !== undefined) changes.onboarding_completed = patch.onboardingCompleted;
    if (patch.onboardingProfile !== undefined) changes.onboarding_profile = patch.onboardingProfile;
    for (const preference of Object.keys(preferenceColumns) as Array<keyof UserPreferences>) {
      const value = patch.preferences?.[preference];
      if (typeof value === 'boolean') changes[preferenceColumns[preference]] = value;
    }
    if (!Object.keys(changes).length) return user;
    const result = await this.db.from('voice_profiles').update(changes).eq('user_id', user.id).select('*').single();
    if (result.error) throw result.error;
    const { id, email, emailVerified, createdAt } = user;
    return this.publicProfile(result.data as ProfileRow, { id, email, emailVerified, createdAt }, user.usage.usedToday);
  }

  async reserveAi(userId: string): Promise<number | null> {
    const { data, error } = await this.db.rpc('voice_reserve_tester_request', { p_user: userId });
    if (error) throw error;
    return typeof data === 'number' ? data : null;
  }

  async listSessions(userId: string): Promise<SavedSession[]> {
    const { data, error } = await this.db.from('voice_sessions').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    return (data as SessionRow[]).map(sessionFromRow);
  }

  async saveSession(session: SavedSession, clientRef: string | null): Promise<SavedSession> {
    const row = {
      id: session.id, user_id: session.userId, title: session.title, summary: session.summary,
      mode: session.mode === 'coaching' ? 'advice' : 'practice', app_scenario: session.scenarioId ?? null,
      coach: INTENSITY_TO_LEGACY[session.intensity], messages: session.turns, recap: session.recap ?? null,
      client_ref: clientRef,
    };
    const saved = await this.db.from('voice_sessions').upsert(row, { onConflict: 'user_id,client_ref', ignoreDuplicates: true }).select('*').maybeSingle();
    if (saved.error) throw saved.error;
    if (saved.data) return sessionFromRow(saved.data as SessionRow);
    const existing = await this.db.from('voice_sessions').select('*').eq('user_id', session.userId).eq('client_ref', clientRef!).single();
    if (existing.error) throw existing.error;
    return sessionFromRow(existing.data as SessionRow);
  }

  async deleteSessions(userId: string, id?: string): Promise<number> {
    const query = this.db.from('voice_sessions').delete({ count: 'exact' }).eq('user_id', userId);
    const { error, count } = await (id ? query.eq('id', id) : query);
    if (error) throw error;
    return count ?? 0;
  }

  async getNotes(userId: string): Promise<UserNotes> {
    const { data, error } = await this.db.from('voice_user_notes').select('note,updated_at').eq('user_id', userId).maybeSingle();
    if (error) throw error;
    return { note: data?.note ?? '', updatedAt: data?.updated_at ?? null };
  }

  async saveNotes(userId: string, note: string): Promise<UserNotes> {
    if (!note) {
      const { error } = await this.db.from('voice_user_notes').delete().eq('user_id', userId);
      if (error) throw error;
      return { note: '', updatedAt: null };
    }

    const { data, error } = await this.db.from('voice_user_notes').upsert({
      user_id: userId, note, updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' }).select('note,updated_at').single();
    if (error) throw error;
    return { note: data.note, updatedAt: data.updated_at };
  }

  async exportData(user: UserProfile): Promise<Record<string, unknown>> {
    const collect = async (table: string) => {
      const rows: unknown[] = [];
      for (let start = 0; ; start += 500) {
        const { data, error } = await this.db.from(table).select('*').eq('user_id', user.id)
          .order(table === 'voice_usage' ? 'day' : 'id').range(start, start + 499);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 500) return rows;
      }
    };
    const [sessions, reports, usage, notes] = await Promise.all([
      collect('voice_sessions'), collect('voice_reports'), collect('voice_usage'), this.getNotes(user.id),
    ]);
    return { profile: user, sessions: (sessions as SessionRow[]).map(sessionFromRow), reports, usage, notes };
  }

  async deleteAccount(user: UserProfile, password: string): Promise<boolean> {
    const verifier = createClient(this.url, this.secret, { auth: { persistSession: false, autoRefreshToken: false } });
    const login = await verifier.auth.signInWithPassword({ email: user.email, password });
    if (login.error) {
      if (login.error.code === 'invalid_credentials' || login.error.code === 'email_not_confirmed') return false;
      throw login.error;
    }
    if (login.data.user?.id !== user.id) return false;
    const deleted = await this.db.auth.admin.deleteUser(user.id);
    if (deleted.error) throw deleted.error;
    return true;
  }

  async addReport(userId: string, category: string, excerpt: string, details: string): Promise<string | null> {
    const reasons: Record<string, string> = {
      'Harmful advice': 'Harmful advice', 'Sexual content': 'Sexual content', 'Inaccurate advice': 'Inaccurate advice',
    };
    const result = await this.db.rpc('voice_submit_report', {
      p_user: userId, p_reason: Object.hasOwn(reasons, category) ? reasons[category] : 'Something else',
      p_category: category, p_content: excerpt, p_note: details.slice(0, 500),
    });
    if (result.error) throw result.error;
    return typeof result.data === 'string' ? result.data : null;
  }
}
