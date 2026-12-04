export type CoachIntensity = 'supportive' | 'straight_talk' | 'brutally_honest';

export type LegacyCoachProfile = 'bestie' | 'straight' | 'wingman';

export type SessionLifecycleState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'reconnecting'
  | 'error'
  | 'ended';

export type CoachExpression =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'analytical'
  | 'straight_talk'
  | 'encouraging'
  | 'playful'
  | 'sarcastic'
  | 'reconnecting'
  | 'completed';

export type SubscriptionStatus =
  | 'none'
  | 'pending'
  | 'active'
  | 'canceled_active'
  | 'grace_period'
  | 'expired'
  | 'revoked'
  | 'refunded';

export type BillingPlanId = 'rizz_voice_weekly' | 'rizz_voice_monthly';

export type PracticeScenarioId =
  | 'break_the_ice'
  | 'second_date'
  | 'set_boundary'
  | 'handle_rejection'
  | 'custom';

export interface CustomPracticeScenarioInput {
  title: string;
  settingDescription: string;
  openingLine?: string;
}

export type AppTab = 'talk' | 'practice' | 'sessions' | 'you';

export type OnboardingGoalId =
  | 'start_conversations'
  | 'better_dates_flirting'
  | 'handle_rejection'
  | 'clear_boundaries';

export type OnboardingFrictionId =
  | 'overthinking'
  | 'running_out_of_words'
  | 'over_texting'
  | 'playing_it_safe';

export interface OnboardingProfile {
  goal?: OnboardingGoalId;
  friction?: OnboardingFrictionId;
}

export interface BillingProduct {
  productId: BillingPlanId;
  billingPeriod: 'weekly' | 'monthly';
  title: string;
  subtitle: string;
  localizedPrice: string | null;
  currencyCode: string | null;
  periodLabel: string;
  dailyTurnAllowance: number;
  priceAvailable: boolean;
}

export interface SubscriptionState {
  status: SubscriptionStatus;
  planId: BillingPlanId | null;
  productTitle: string | null;
  autoRenewing: boolean;
  expiresAt: string | null;
  graceEndsAt: string | null;
  purchaseToken: string | null;
  provider: 'google_play' | 'developer_preview' | null;
  entitled: boolean;
  verifiedAt: string | null;
}

export interface DailyUsageState {
  dateKey: string;
  usedToday: number;
  dailyLimit: number;
  remainingToday: number;
  unlimited?: boolean;
}

export interface UserPreferences {
  spokenReplies: boolean;
  captions: boolean;
  reducedMotion: boolean;
  saveTranscripts: boolean;
  microphoneConsentGranted: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  adultConfirmedAt: string | null;
  termsAcceptedAt: string | null;
  intensity: CoachIntensity;
  legacyProfile?: LegacyCoachProfile;
  onboardingCompleted: boolean;
  onboardingProfile?: OnboardingProfile;
  preferences: UserPreferences;
  subscription: SubscriptionState;
  testerAccess?: boolean;
  testerAccessExpiresAt?: string | null;
  usage: DailyUsageState;
  createdAt: string;
}

export interface UserNotes {
  note: string;
  updatedAt: string | null;
}

export interface ConversationTurn {
  id: string;
  role: 'user' | 'coach' | 'roleplay';
  text: string;
  timestamp: string;
  expression?: CoachExpression;
  observation?: string;
  improvement?: string;
  exampleLine?: string;
}

export interface PracticeFeedback {
  whatWorked: string;
  improvement: string;
  exampleLine: string;
}

export interface SessionRecap {
  topic: string;
  whatHappened?: string;
  conclusion?: string;
  keep: string;
  improve: string;
  nextAttempt: string;
  isShortSession: boolean;
}

export interface SavedSession {
  id: string;
  userId: string;
  title: string;
  summary: string;
  mode: 'coaching' | 'practice';
  scenarioId?: PracticeScenarioId;
  intensity: CoachIntensity;
  createdAt: string;
  turns: ConversationTurn[];
  recap?: SessionRecap;
}

export interface PracticeScenario {
  id: PracticeScenarioId;
  title: string;
  subtitle: string;
  settingTitle: string;
  settingDescription: string;
  openingLine: string;
  goalHint: string;
}

export interface LiveTokenPayload {
  token: string;
  expiresAt: string;
  model: string;
  intensity: CoachIntensity;
  mode: 'coaching' | 'practice';
  scenarioId?: PracticeScenarioId;
  usage: DailyUsageState;
}

export interface BillingCatalogResponse {
  billingMode: 'google_play' | 'developer_preview' | 'store_unavailable';
  packageName: string;
  dailyTurnLimit: number;
  products: BillingProduct[];
  developerPreviewNotice?: string;
}
