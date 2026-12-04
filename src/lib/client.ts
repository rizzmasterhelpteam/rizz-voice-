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

// Keep auth bearer token strictly in JS memory (never persisted to localStorage/sessionStorage)
let memoryAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'RizzVoice',
    ...(init.headers as Record<string, string> | undefined),
  };

  if (memoryAuthToken) {
    headers.Authorization = `Bearer ${memoryAuthToken}`;
  }

  let res: Response;
  try {
    res = await fetch(path, { ...init, credentials: 'include', headers });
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
  }): Promise<{ token: string; user: UserProfile; verificationRequired: boolean }> {
    const res = await request<{ token: string; user: UserProfile; verificationRequired: boolean }>(
      '/api/auth/signup',
      { method: 'POST', body: JSON.stringify(payload) }
    );
    setAuthToken(res.token);
    return res;
  },

  async signIn(payload: {
    email: string;
    password: string;
  }): Promise<{ token: string; user: UserProfile }> {
    const res = await request<{ token: string; user: UserProfile }>('/api/auth/signin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setAuthToken(res.token);
    return res;
  },

  async signOut(): Promise<void> {
    try {
      await request('/api/auth/signout', { method: 'POST' });
    } finally {
      setAuthToken(null);
    }
  },

  async getSession(): Promise<{ authenticated: boolean; user: UserProfile | null }> {
    return request('/api/auth/session');
  },

  async getMe(): Promise<{ user: UserProfile }> {
    return request('/api/auth/me');
  },

  async verifyEmail(): Promise<{ ok: boolean; user: UserProfile }> {
    return request('/api/auth/verify-email', { method: 'POST' });
  },

  async forgotPassword(email: string): Promise<{ ok: boolean; message: string }> {
    return request('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  async updatePassword(newPassword: string): Promise<{ ok: boolean }> {
    return request('/api/auth/update-password', {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    });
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

  async exportAccountData(): Promise<Record<string, unknown>> {
    return request('/api/account/export');
  },

  async deleteAccount(password: string, confirmed: boolean): Promise<{ ok: boolean; note: string }> {
    const res = await request<{ ok: boolean; note: string }>('/api/account/delete', {
      method: 'POST',
      body: JSON.stringify({ password, confirmed }),
    });
    setAuthToken(null);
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
