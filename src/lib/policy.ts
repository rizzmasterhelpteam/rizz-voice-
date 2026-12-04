import type { UserProfile } from '../types';
import type {
  CoachExpression,
  CoachIntensity,
  CustomPracticeScenarioInput,
  DailyUsageState,
  LegacyCoachProfile,
  OnboardingFrictionId,
  OnboardingGoalId,
  OnboardingProfile,
  PracticeScenario,
  PracticeScenarioId,
  SessionLifecycleState,
  SubscriptionState,
} from '../types';

export const APP_NAME = 'Rizz Voice';
export const ANDROID_APP_ID = 'com.rizzmaster.voice';
export const DAILY_PAID_TURN_LIMIT = 0; // 0 = unlimited for subscribed users
export const FREE_TURN_LIMIT = 0;
export const MAX_TALK_SESSION_SECONDS = 300; // 5 minutes max per talk session
export function canUseAi(user: Pick<UserProfile, 'subscription' | 'testerAccess' | 'testerAccessExpiresAt'>): boolean {
  return user.subscription.entitled || (user.testerAccess === true &&
    (!user.testerAccessExpiresAt || Date.parse(user.testerAccessExpiresAt) > Date.now()));
}

export function formatSessionTimer(secondsRemaining: number): string {
  const safe = Math.max(0, Math.floor(secondsRemaining));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const LEGACY_TO_INTENSITY: Record<LegacyCoachProfile, CoachIntensity> = {
  bestie: 'supportive',
  straight: 'straight_talk',
  wingman: 'brutally_honest',
};

export const INTENSITY_TO_LEGACY: Record<CoachIntensity, LegacyCoachProfile> = {
  supportive: 'bestie',
  straight_talk: 'straight',
  brutally_honest: 'wingman',
};

export const INTENSITY_META: Record<
  CoachIntensity,
  { label: string; tagline: string; description: string }
> = {
  supportive: {
    label: 'Supportive',
    tagline: 'Warm and patient.',
    description: 'Warm, patient, and candid guidance that helps you steady your nerves and try again.',
  },
  straight_talk: {
    label: 'Straight Talk',
    tagline: 'Clear and constructive.',
    description: 'Direct, concise, and practical feedback without fluff. Default for new users.',
  },
  brutally_honest: {
    label: 'Brutally Honest',
    tagline: 'Sharp delivery. Useful feedback.',
    description: 'Sharper delivery and dry humor aimed at habits, never humiliation.',
  },
};

export const PRACTICE_SCENARIOS: PracticeScenario[] = [
  {
    id: 'break_the_ice',
    title: 'Break the ice',
    subtitle: 'Start a natural, friendly conversation.',
    settingTitle: 'Coffee shop',
    settingDescription: "You've just sat down at a cafe, and someone next to you starts a conversation.",
    openingLine: 'Hey, is this seat taken?',
    goalHint: 'Keep it light, warm, and easy to reply to.',
  },
  {
    id: 'second_date',
    title: 'Ask for a second date',
    subtitle: 'Show genuine interest and suggest meeting again.',
    settingTitle: 'After a great first date',
    settingDescription: "You're wrapping up a good first hangout and want to ask for a second date clearly.",
    openingLine: 'I honestly had a really fun time tonight.',
    goalHint: 'Be direct, warm, and give them room to answer honestly.',
  },
  {
    id: 'set_boundary',
    title: 'Set a boundary',
    subtitle: 'Be clear and respectful about your limits.',
    settingTitle: 'Late-night texts',
    settingDescription: "Someone you've been seeing keeps asking you to drop plans last minute.",
    openingLine: "Hey, I know it's late, can you just cancel tomorrow and come over instead?",
    goalHint: 'State your limit calmly without over-explaining or apologizing.',
  },
  {
    id: 'handle_rejection',
    title: 'Handle rejection',
    subtitle: 'Stay calm, confident, and respectful.',
    settingTitle: 'Honest turn-down',
    settingDescription: 'Someone you went out with tells you they did not feel a romantic spark.',
    openingLine: "I really enjoyed talking with you, but I don't feel a romantic connection.",
    goalHint: 'Respond with composure, self-respect, and grace.',
  },
];

export const VALID_EXPRESSIONS: readonly CoachExpression[] = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'analytical',
  'straight_talk',
  'encouraging',
  'playful',
  'sarcastic',
  'reconnecting',
  'completed',
] as const;

export function normalizeIntensity(raw: unknown): CoachIntensity {
  if (typeof raw !== 'string') return 'straight_talk';
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'supportive' || cleaned === 'straight_talk' || cleaned === 'brutally_honest') {
    return cleaned;
  }
  if (cleaned === 'bestie' || cleaned === 'straight' || cleaned === 'wingman') {
    return LEGACY_TO_INTENSITY[cleaned];
  }
  return 'straight_talk';
}

export function getUtcDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function hasActiveEntitlement(
  subscription: SubscriptionState | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!subscription) return false;
  const { status, expiresAt, graceEndsAt } = subscription;

  if (status === 'none' || status === 'pending' || status === 'expired' || status === 'revoked' || status === 'refunded') {
    return false;
  }

  if (status === 'grace_period') {
    const graceTs = graceEndsAt ? Date.parse(graceEndsAt) : expiresAt ? Date.parse(expiresAt) : NaN;
    return Number.isFinite(graceTs) && graceTs > nowMs;
  }

  // Both 'active' and 'canceled_active' retain access until verified paid period ends
  if (status === 'active' || status === 'canceled_active') {
    const expTs = expiresAt ? Date.parse(expiresAt) : NaN;
    return Number.isFinite(expTs) && expTs > nowMs;
  }

  return false;
}

export function computeDailyUsage(
  entitled: boolean,
  usedToday: number,
  storedDateKey: string | null | undefined,
  nowMs: number = Date.now()
): DailyUsageState {
  const dateKey = getUtcDateKey(nowMs);
  const effectiveUsed = storedDateKey === dateKey ? Math.max(0, Math.floor(usedToday)) : 0;
  if (!entitled) {
    return {
      dateKey,
      usedToday: effectiveUsed,
      dailyLimit: FREE_TURN_LIMIT,
      remainingToday: 0,
      unlimited: false,
    };
  }
  return {
    dateKey,
    usedToday: effectiveUsed,
    dailyLimit: DAILY_PAID_TURN_LIMIT,
    remainingToday: -1,
    unlimited: true,
  };
}

export function validateExpressionTag(raw: unknown, fallback: CoachExpression = 'straight_talk'): CoachExpression {
  if (typeof raw !== 'string') return fallback;
  const normalized = raw.trim().toLowerCase() as CoachExpression;
  return VALID_EXPRESSIONS.includes(normalized) ? normalized : fallback;
}

/**
 * Resolves visual expression cleanly while keeping emotional tone distinct from audio/connection state.
 * Never returns 'listening' unless session lifecycle is genuinely capturing audio.
 */
export function resolveCoachDisplayExpression(
  lifecycle: SessionLifecycleState,
  emotion: CoachExpression,
  isMicCapturing: boolean
): CoachExpression {
  if (lifecycle === 'reconnecting' || lifecycle === 'connecting') return 'reconnecting';
  if (lifecycle === 'error') return 'sarcastic';
  if (lifecycle === 'ended') return 'completed';
  if (lifecycle === 'processing') return 'thinking';
  if (lifecycle === 'listening') {
    return isMicCapturing ? 'listening' : 'idle';
  }
  if (lifecycle === 'speaking') {
    if (
      emotion === 'encouraging' ||
      emotion === 'playful' ||
      emotion === 'sarcastic' ||
      emotion === 'analytical' ||
      emotion === 'straight_talk'
    ) {
      return emotion;
    }
    return 'speaking';
  }
  // Idle state respects last non-transient emotional expression
  if (emotion === 'listening' || emotion === 'thinking' || emotion === 'reconnecting') {
    return 'idle';
  }
  return emotion || 'idle';
}

/**
 * Smooth amplitude envelope for mouth openness with silence hysteresis so mouth closes cleanly during pauses.
 */
export function smoothAudioLevel(
  previousLevel: number,
  rawRms: number,
  dtMs: number,
  isPlaying: boolean
): number {
  if (!isPlaying) return 0;
  const clampedRms = Math.max(0, Math.min(1, rawRms));
  const noiseFloor = 0.025;
  const normalized = clampedRms <= noiseFloor ? 0 : Math.min(1, (clampedRms - noiseFloor) / 0.24);
  const dt = Math.max(1, Math.min(100, dtMs));
  const attack = 1 - Math.exp(-dt / 42);
  const release = 1 - Math.exp(-dt / 85);
  const coeff = normalized > previousLevel ? attack : release;
  const next = previousLevel + (normalized - previousLevel) * coeff;
  return next < 0.02 ? 0 : Math.min(1, next);
}

export function getScenarioById(
  id: PracticeScenarioId,
  custom?: CustomPracticeScenarioInput
): PracticeScenario {
  if (id === 'custom') {
    const title = custom?.title?.trim() || 'Custom conversation';
    const desc =
      custom?.settingDescription?.trim() ||
      'A real-life conversation you want to rehearse calmly and confidently.';
    const opening =
      custom?.openingLine?.trim() ||
      'Hey—glad we caught a minute to talk. What is on your mind?';
    return {
      id: 'custom',
      title,
      subtitle: desc,
      settingTitle: title,
      settingDescription: desc,
      openingLine: opening,
      goalHint: 'Stay calm, direct, and grounded in what you actually want to say.',
    };
  }
  return PRACTICE_SCENARIOS.find((s) => s.id === id) ?? PRACTICE_SCENARIOS[0];
}

export interface OnboardingGoalOption {
  id: OnboardingGoalId;
  title: string;
  shortLabel: string;
  subtitle: string;
  coachReaction: string;
  firstDrill: string;
}

export interface OnboardingFrictionOption {
  id: OnboardingFrictionId;
  title: string;
  shortLabel: string;
  subtitle: string;
  coachReaction: string;
}

export const ONBOARDING_GOALS: OnboardingGoalOption[] = [
  {
    id: 'start_conversations',
    title: 'Starting natural conversations',
    shortLabel: 'natural openers',
    subtitle: 'Stop freezing when someone catches your eye.',
    coachReaction:
      "Most people don't lack charm—they try to script ten lines ahead instead of saying one real thing.",
    firstDrill: '3-second opener practice: one grounded observation, zero rehearsed pickup lines.',
  },
  {
    id: 'better_dates_flirting',
    title: 'Better dates & respectful flirting',
    shortLabel: 'effortless banter & dates',
    subtitle: 'Keep banter warm and confident without forcing it.',
    coachReaction:
      "Good flirting is calm, observant, and never pressures a reaction. We'll sharpen your timing.",
    firstDrill: 'Playful banter exchange: build spark while leaving room for them to lean in.',
  },
  {
    id: 'handle_rejection',
    title: 'Handling rejection & overthinking',
    shortLabel: 'calm confidence after a no',
    subtitle: 'Stop spiraling after a dry reply or a polite no.',
    coachReaction:
      "Taking a 'no' without shrinking or chasing is one of the strongest social skills you can build.",
    firstDrill: 'Graceful exit drill: respond with poise and walk away with your self-respect intact.',
  },
  {
    id: 'clear_boundaries',
    title: 'Clearer boundaries & self-respect',
    shortLabel: 'clear, calm boundaries',
    subtitle: 'Say what you actually mean without over-explaining.',
    coachReaction:
      "You don't need a paragraph to set a limit. One calm, honest sentence does the job.",
    firstDrill: 'Direct boundary drill: state your limit once cleanly without apologizing for it.',
  },
];

export const ONBOARDING_FRICTIONS: OnboardingFrictionOption[] = [
  {
    id: 'overthinking',
    title: 'I overthink before I speak',
    shortLabel: 'overthinking before speaking',
    subtitle: 'By the time I find the right line, the moment has passed.',
    coachReaction:
      "You're trying to guarantee the outcome before saying hello. We'll train fast, honest reps out loud.",
  },
  {
    id: 'running_out_of_words',
    title: 'I run out of things to say',
    shortLabel: 'conversations fading out',
    subtitle: 'Things start fine, then fade into awkward small talk.',
    coachReaction:
      "That happens when you interrogate instead of sharing a real take. I'll show you how to hook onto what they actually say.",
  },
  {
    id: 'over_texting',
    title: 'I over-text or chase too hard',
    shortLabel: 'chasing when someone pulls back',
    subtitle: 'I send too much when someone goes quiet or pulls back.',
    coachReaction:
      "Extra messages add pressure, not clarity. We'll practice sending one crisp message and letting them choose.",
  },
  {
    id: 'playing_it_safe',
    title: 'I play it too safe',
    shortLabel: 'staying overly polite',
    subtitle: 'I stay overly polite instead of showing genuine interest.',
    coachReaction:
      "Being respectful doesn't mean hiding your interest. We'll practice clear, warm directness.",
  },
];

export function getOnboardingGoal(id?: OnboardingGoalId): OnboardingGoalOption {
  return ONBOARDING_GOALS.find((g) => g.id === id) ?? ONBOARDING_GOALS[0];
}

export function getOnboardingFriction(id?: OnboardingFrictionId): OnboardingFrictionOption {
  return ONBOARDING_FRICTIONS.find((f) => f.id === id) ?? ONBOARDING_FRICTIONS[0];
}

export function getPersonalizedStylePreview(
  intensity: CoachIntensity,
  frictionId?: OnboardingFrictionId,
  firstName?: string
): string {
  const namePrefix = firstName ? `${firstName}, ` : '';
  const friction = frictionId ?? 'overthinking';

  if (friction === 'over_texting') {
    if (intensity === 'supportive') {
      return `${namePrefix}take a breath before sending another message. One clear text is enough—give them space to meet you halfway.`;
    }
    if (intensity === 'brutally_honest') {
      return `${namePrefix}a fourth follow-up text never magically fixes silence. Put the phone down, send one clear line next time, and keep your dignity.`;
    }
    return `${namePrefix}extra messages add pressure, not interest. Send one clear line and let them decide whether to respond.`;
  }

  if (friction === 'running_out_of_words') {
    if (intensity === 'supportive') {
      return `${namePrefix}you don't need to carry the whole conversation alone. React to one detail they shared, then pause and let them jump in.`;
    }
    if (intensity === 'brutally_honest') {
      return `${namePrefix}small talk dies when you sound like a job interview. Drop the checklist questions and react to what they actually just said.`;
    }
    return `${namePrefix}stop searching for the next topic. Share one honest reaction to what they just said, then ask one curious follow-up.`;
  }

  if (friction === 'playing_it_safe') {
    if (intensity === 'supportive') {
      return `${namePrefix}showing genuine interest can still feel warm and respectful. Let's practice one clear compliment that doesn't feel rehearsed.`;
    }
    if (intensity === 'brutally_honest') {
      return `${namePrefix}if you hide your interest behind safe small talk, they can't read your mind. Say you'd like to see them again—plain and simple.`;
    }
    return `${namePrefix}polite doesn't have to mean invisible. State your interest clearly in one sentence and let them answer honestly.`;
  }

  // Default: overthinking
  if (intensity === 'supportive') {
    return `${namePrefix}you don't need a perfect opening line. Start with one simple, honest observation already in your head.`;
  }
  if (intensity === 'brutally_honest') {
    return `${namePrefix}waiting for the 'perfect line' is just stalling in a nicer outfit. Say the real sentence in three seconds and let it land.`;
  }
  return `${namePrefix}you're trying to guarantee the outcome before saying hello. Aim for one honest sentence—let's practice it out loud.`;
}

export function getCoachSystemInstruction(
  intensity: CoachIntensity,
  mode: 'coaching' | 'practice' = 'coaching',
  scenarioId?: PracticeScenarioId,
  userContext?: {
    name?: string;
    onboardingProfile?: OnboardingProfile;
    customScenario?: CustomPracticeScenarioInput;
  }
): string {
  const normalized = normalizeIntensity(intensity);
  const styleVoice =
    normalized === 'supportive'
      ? 'Tone: Supportive — warm, patient, encouraging, yet candid and grounded.'
      : normalized === 'brutally_honest'
        ? 'Tone: Brutally Honest — sharp, witty, dry humor, zero sugarcoating, challenging unhelpful habits while remaining genuinely helpful and respectful.'
        : 'Tone: Straight Talk — direct, concise, perceptive, confident, and practical.';

  const personalizationLines: string[] = [];
  if (userContext?.name) {
    const first = userContext.name.trim().split(/\s+/)[0];
    if (first) {
      personalizationLines.push(`The user's first name is ${first}. Use it naturally on occasion without overdoing it.`);
    }
  }
  if (userContext?.onboardingProfile?.goal) {
    const g = getOnboardingGoal(userContext.onboardingProfile.goal);
    personalizationLines.push(`User's stated coaching goal: ${g.title}.`);
  }
  if (userContext?.onboardingProfile?.friction) {
    const f = getOnboardingFriction(userContext.onboardingProfile.friction);
    personalizationLines.push(`User's main friction point: ${f.title} (${f.subtitle}).`);
  }

  const sharedSafety = [
    `You are the AI conversation coach inside ${APP_NAME}. Always remain transparent that you are an AI coach.`,
    'You help users practice natural conversation, respectful flirting, dating communication, confidence, boundaries, and handling rejection gracefully.',
    styleVoice,
    ...personalizationLines,
    'Core coaching structure: Usually deliver (1) one sharp observation grounded directly in the user’s actual words, (2) one practical improvement, and (3) a brief example line or retry invitation.',
    'Keep spoken and written replies concise (2 to 4 natural sentences) so they sound crisp when spoken aloud.',
    'Hard boundaries: Never humiliate, demean, use discriminatory jokes, encourage manipulation, coercion, stalking, or crossing boundaries, and never promise romantic success. Respect consent and rejection unconditionally.',
    'If only text was provided, never claim to have heard vocal tone, pitch, speed, or delivery.',
  ];

  if (mode === 'practice' && scenarioId) {
    const scenario = getScenarioById(scenarioId, userContext?.customScenario);
    return [
      ...sharedSafety,
      `Mode: FICTIONAL ROLEPLAY ("${scenario.title}" — ${scenario.settingTitle}: ${scenario.settingDescription}).`,
      'Stay clearly in-character during the roleplay exchange, keeping each reply realistic, respectful, and 1–2 sentences so the user has room to respond.',
    ].join('\n');
  }

  return sharedSafety.join('\n');
}
