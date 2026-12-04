import { auth, authReturnUrl } from './auth';
import type {
  BillingCatalogResponse,
  BillingPlanId,
  CoachExpression,
  CoachIntensity,
  ConversationTurn,
  CustomPracticeScenarioInput,
  DailyUsageState,
  LiveTokenPayload,
  OnboardingProfile,
  PracticeFeedback,
  PracticeScenarioId,
  SavedSession,
  SessionRecap,
  UserNotes,
  UserPreferences,
  UserProfile,
} from '../types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly usage?: DailyUsageState;

  constructor(message: string, status: number, code: string, usage?: DailyUsageState) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.usage = usage;
  }
}

function requireAuthClient() {
  if (!auth) throw new ApiError('Account services are unavailable.', 503, 'AUTH_UNAVAILABLE');
  return auth;
}

function authError(error: { status?: number; code?: string; message: string }): ApiError {
  return new ApiError(error.message, error.status ?? 400, error.code ?? 'AUTH_FAILED');
}

function apiUrl(path: string): string {
  // Vite and Vercel serve the web API on the same origin. Capacitor serves its bundle locally.
  const isNative = Boolean((window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
  const base = isNative ? import.meta.env.VITE_API_BASE_URL : undefined;
  return base ? new URL(path, base).href : path;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };

  const token = (await auth?.getSession())?.data.session?.access_token;
  if (token) headers.Authorization = 'Bearer ' + token;

  let res: Response;
  try {
    res = await fetch(apiUrl(path), { ...init, credentials: 'omit', headers });
  } catch {
    throw new ApiError(
      'Unable to reach Rizz Voice servers. Check your connection and try again.',
      0,
      'NETWORK_OFFLINE'
    );
  }

  const text = await res.text();
  let data: Record<string, unknown> = {};
  let parsedJson = false;
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
        parsedJson = true;
      } else {
        data = { error: text };
      }
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const code =
      typeof data.code === 'string'
        ? data.code
        : res.status === 402
          ? 'SUBSCRIPTION_REQUIRED'
          : res.status === 429
            ? 'DAILY_QUOTA_EXHAUSTED'
            : res.status === 401
              ? 'AUTH_REQUIRED'
              : 'REQUEST_FAILED';

    const message =
      typeof data.error === 'string' && parsedJson
        ? data.error
        : `Request failed (${res.status}).`;

    throw new ApiError(
      message,
      res.status,
      code,
      data.usage as DailyUsageState | undefined
    );
  }

  if (text && !parsedJson) {
    throw new ApiError(
      'Received an unexpected response from the server. Please try again.',
      res.status || 502,
      'INVALID_RESPONSE'
    );
  }

  return data as T;
}

export const apiClient = {
  // Auth
  async signUp(payload: {
    name: string;
    email: string;
    password: string;
    adultConfirmed: boolean;
    termsAccepted: boolean;
    intensity?: CoachIntensity;
  }): Promise<{ user: UserProfile | null }> {
    const result = await requireAuthClient().signUp({
      email: payload.email,
      password: payload.password,
      options: {
        emailRedirectTo: authReturnUrl('/auth/confirm'),
        data: {
          display_name: payload.name.slice(0, 60), intensity: payload.intensity,
          adult_confirmed: payload.adultConfirmed, terms_accepted: payload.termsAccepted,
        },
      },
    });
    if (result.error) throw authError(result.error);
    return result.data.session ? apiClient.getMe() : { user: null };
  },

  async signIn(payload: { email: string; password: string }): Promise<{ user: UserProfile }> {
    const result = await requireAuthClient().signInWithPassword(payload);
    if (result.error) throw authError(result.error);
    return apiClient.getMe();
  },

  async signOut(): Promise<void> {
    const result = await requireAuthClient().signOut({ scope: 'local' });
    if (result.error) throw authError(result.error);
  },

  async getSession(): Promise<{ authenticated: boolean; user: UserProfile | null }> {
    if (!auth || !(await auth.getSession()).data.session) return { authenticated: false, user: null };
    try {
      const { user } = await apiClient.getMe();
      return { authenticated: true, user };
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await auth.signOut({ scope: 'local' });
        return { authenticated: false, user: null };
      }
      throw error;
    }
  },

  async getMe(): Promise<{ user: UserProfile }> {
    return request('/api/auth/me');
  },

  async resendConfirmation(email: string): Promise<void> {
    const result = await requireAuthClient().resend({
      type: 'signup', email, options: { emailRedirectTo: authReturnUrl('/auth/confirm') },
    });
    if (result.error) throw authError(result.error);
  },

  async forgotPassword(email: string): Promise<{ ok: boolean; message: string }> {
    const result = await requireAuthClient().resetPasswordForEmail(email, { redirectTo: authReturnUrl('/auth/reset-password') });
    if (result.error) throw authError(result.error);
    return { ok: true, message: 'If the account exists, a password reset link has been sent.' };
  },

  async updatePassword(newPassword: string): Promise<{ ok: boolean }> {
    const client = requireAuthClient();
    const result = await client.updateUser({ password: newPassword });
    if (result.error) throw authError(result.error);
    await client.signOut();
    return { ok: true };
  },

  // Billing
  async getBillingCatalog(): Promise<BillingCatalogResponse> {
    return request('/api/billing/catalog');
  },

  async getEntitlement(): Promise<{
    entitled: boolean;
    subscription: UserProfile['subscription'];
    usage: DailyUsageState;
  }> {
    return request('/api/billing/entitlement');
  },

  async verifyPurchase(payload: {
    planId: BillingPlanId;
    purchaseToken?: string;
    purchaseState?: 'purchased' | 'pending' | 'canceled';
    provider?: 'google_play' | 'developer_preview';
  }): Promise<{
    ok: boolean;
    unlocked: boolean;
    status: string;
    message?: string;
    user: UserProfile;
  }> {
    return request('/api/billing/verify-purchase', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async restorePurchases(purchaseToken?: string): Promise<{
    ok: boolean;
    restored: boolean;
    user: UserProfile;
    message: string;
  }> {
    return request('/api/billing/restore', {
      method: 'POST',
      body: JSON.stringify({ purchaseToken }),
    });
  },

  async triggerLifecycleEvent(
    event: 'cancel_renewal' | 'grace_period' | 'expire' | 'revoke' | 'refund' | 'renew'
  ): Promise<{ ok: boolean; user: UserProfile }> {
    return request('/api/billing/lifecycle', {
      method: 'POST',
      body: JSON.stringify({ event }),
    });
  },

  // Protected AI Coaching
  async mintLiveToken(payload: {
    intensity?: CoachIntensity;
    mode?: 'coaching' | 'practice';
    scenarioId?: PracticeScenarioId;
    customScenario?: CustomPracticeScenarioInput;
  }): Promise<LiveTokenPayload> {
    return request('/api/live/token', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async sendCoachTurn(payload: {
    message?: string;
    audioBase64?: string;
    audioMimeType?: string;
    history: ConversationTurn[];
    intensity?: CoachIntensity;
    spokenReplies?: boolean;
  }): Promise<{
    userTranscript: string;
    reply: string;
    expression: CoachExpression;
    observation: string;
    improvement: string;
    exampleLine: string;
    audio: { base64Wav: string; mimeType: string } | null;
    usage: DailyUsageState;
  }> {
    return request('/api/coach/turn', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async sendPracticeTurn(payload: {
    scenarioId: PracticeScenarioId;
    customScenario?: CustomPracticeScenarioInput;
    message?: string;
    audioBase64?: string;
    audioMimeType?: string;
    history: ConversationTurn[];
    intensity?: CoachIntensity;
    spokenReplies?: boolean;
  }): Promise<{
    userTranscript?: string;
    roleplayLine: string;
    expression: CoachExpression;
    audio: { base64Wav: string; mimeType: string } | null;
    usage: DailyUsageState;
  }> {
    return request('/api/practice/turn', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async requestPracticeFeedback(payload: {
    scenarioId: PracticeScenarioId;
    customScenario?: CustomPracticeScenarioInput;
    history: ConversationTurn[];
    intensity?: CoachIntensity;
    inputChannel: 'voice' | 'text';
  }): Promise<{
    feedback: PracticeFeedback;
    expression: CoachExpression;
    usage: DailyUsageState;
  }> {
    return request('/api/practice/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async generateRecap(payload: {
    turns: ConversationTurn[];
    mode: 'coaching' | 'practice';
    scenarioId?: PracticeScenarioId;
    customScenario?: CustomPracticeScenarioInput;
  }): Promise<{ recap: SessionRecap }> {
    return request('/api/sessions/recap', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Account & Data (always accessible)
  async updateProfile(payload: {
    name?: string;
    intensity?: CoachIntensity;
    onboardingCompleted?: boolean;
    onboardingProfile?: OnboardingProfile;
    preferences?: Partial<UserPreferences>;
  }): Promise<{ user: UserProfile }> {
    return request('/api/account/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  async listSessions(query?: string): Promise<{ sessions: SavedSession[] }> {
    const qs = query ? `?q=${encodeURIComponent(query)}` : '';
    const res = await request<{ sessions?: SavedSession[] }>(`/api/sessions${qs}`);
    return { sessions: Array.isArray(res?.sessions) ? res.sessions : [] };
  },

  async saveSession(payload: {
    id?: string;
    title: string;
    summary: string;
    mode: 'coaching' | 'practice';
    scenarioId?: PracticeScenarioId;
    turns: ConversationTurn[];
    recap?: SessionRecap;
  }): Promise<{ session: SavedSession }> {
    return request('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async deleteSession(id: string): Promise<{ ok: boolean }> {
    return request(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async deleteAllSessions(): Promise<{ ok: boolean; deletedCount: number }> {
    return request('/api/sessions', { method: 'DELETE' });
  },

  async getNotes(): Promise<UserNotes> {
    return request('/api/account/notes');
  },

  async saveNotes(note: string): Promise<UserNotes> {
    return request('/api/account/notes', { method: 'PUT', body: JSON.stringify({ note }) });
  },

  async exportAccountData(): Promise<Record<string, unknown>> {
    return request('/api/account/export');
  },

  async deleteAccount(password: string, confirmed: boolean): Promise<{ ok: boolean; note: string }> {
    const res = await request<{ ok: boolean; note: string }>('/api/account/delete', {
      method: 'POST',
      body: JSON.stringify({ password, confirmed }),
    });
    await auth?.signOut({ scope: 'local' }).catch(() => {});
    return res;
  },

  async submitReport(payload: {
    category: string;
    excerpt: string;
    details: string;
  }): Promise<{ ok: boolean; reportId: string }> {
    return request('/api/reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
