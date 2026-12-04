import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDailyUsage,
  DAILY_PAID_TURN_LIMIT,
  formatSessionTimer,
  getCoachSystemInstruction,
  getPersonalizedStylePreview,
  hasActiveEntitlement,
  MAX_TALK_SESSION_SECONDS,
  normalizeIntensity,
  resolveCoachDisplayExpression,
  smoothAudioLevel,
  validateExpressionTag,
} from '../src/lib/policy';
import {
  COACH_ACTIONS,
  getNextInteractiveAction,
  resolveActiveCoachAction,
  selectCoachActionForTurn,
} from '../src/lib/coachActions';
test('legacy profile compatibility maps wingman, bestie, and straight cleanly', () => {
  assert.equal(normalizeIntensity('bestie'), 'supportive');
  assert.equal(normalizeIntensity('straight'), 'straight_talk');
  assert.equal(normalizeIntensity('wingman'), 'brutally_honest');
  assert.equal(normalizeIntensity(undefined), 'straight_talk');
  assert.equal(normalizeIntensity('unknown_value'), 'straight_talk');
});

test('expression resolution never shows listening without active mic capture', () => {
  assert.equal(resolveCoachDisplayExpression('listening', 'idle', false), 'idle');
  assert.equal(resolveCoachDisplayExpression('listening', 'idle', true), 'listening');
  assert.equal(resolveCoachDisplayExpression('processing', 'playful', false), 'thinking');
  assert.equal(resolveCoachDisplayExpression('speaking', 'encouraging', false), 'encouraging');
  assert.equal(resolveCoachDisplayExpression('ended', 'straight_talk', false), 'completed');
  assert.equal(validateExpressionTag('not_a_real_tag', 'straight_talk'), 'straight_talk');
});

test('audio level smoothing closes mouth cleanly on pause or stop', () => {
  const open = smoothAudioLevel(0, 0.25, 32, true);
  assert.ok(open > 0.2, 'expected mouth openness to rise on audible speech');
  const closed = smoothAudioLevel(open, 0.25, 32, false);
  assert.equal(closed, 0, 'mouth must close immediately when playback stops');
  const noiseFloor = smoothAudioLevel(0, 0.01, 16, true);
  assert.equal(noiseFloor, 0, 'silence below noise floor keeps mouth closed');
});

test('coach action choreography maps cues to the 6 generated actions and respects speaking lock', () => {
  assert.equal(Object.keys(COACH_ACTIONS).length, 6);
  assert.equal(
    selectCoachActionForTurn({
      expression: 'straight_talk',
      reply: 'Hold on—slow down and respect that boundary first.',
    }),
    'hold_up'
  );
  assert.equal(
    selectCoachActionForTurn({
      expression: 'straight_talk',
      reply: 'You nailed it with that opener.',
    }),
    'celebrate'
  );
  assert.equal(
    selectCoachActionForTurn({
      expression: 'sarcastic',
      reply: 'Fair enough, let us keep it simple.',
    }),
    'shrug'
  );
  assert.equal(
    selectCoachActionForTurn({
      expression: 'encouraging',
      reply: 'That sounded natural and relaxed.',
      turnIndex: 1,
    }),
    'approve'
  );
  assert.equal(
    selectCoachActionForTurn({
      expression: 'straight_talk',
      reply: 'Keep it light.',
      exampleLine: 'Hey, is that drink worth ordering?',
    }),
    'point'
  );

  // Speaking must always stay pixel-locked on the rigged talking face (returns null action)
  assert.equal(
    resolveActiveCoachAction({
      lifecycle: 'speaking',
      isMicCapturing: false,
      requestedAction: 'point',
      expression: 'straight_talk',
    }),
    null
  );
  // Active mic listening always leans in
  assert.equal(
    resolveActiveCoachAction({
      lifecycle: 'listening',
      isMicCapturing: true,
      requestedAction: null,
      expression: 'listening',
    }),
    'lean_in'
  );
  // Interactive idle tap cycles cleanly across reactions
  assert.equal(getNextInteractiveAction(0), 'point');
  assert.equal(getNextInteractiveAction(1), 'approve');
  assert.equal(getNextInteractiveAction(2), 'shrug');
  assert.equal(getNextInteractiveAction(3), 'celebrate');
  assert.equal(getNextInteractiveAction(4), 'point');
});

test('entitlement policy preserves access on canceled_active and grace_period, blocks pending/expired/revoked', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const future = new Date(now + 86_400_000).toISOString();
  const past = new Date(now - 86_400_000).toISOString();

  assert.equal(
    hasActiveEntitlement(
      {
        status: 'pending',
        planId: 'rizz_voice_monthly',
        productTitle: 'Rizz Voice Monthly',
        autoRenewing: false,
        expiresAt: future,
        graceEndsAt: null,
        purchaseToken: 't1',
        provider: 'google_play',
        entitled: false,
        verifiedAt: null,
      },
      now
    ),
    false
  );

  assert.equal(
    hasActiveEntitlement(
      {
        status: 'canceled_active',
        planId: 'rizz_voice_monthly',
        productTitle: 'Rizz Voice Monthly',
        autoRenewing: false,
        expiresAt: future,
        graceEndsAt: null,
        purchaseToken: 't2',
        provider: 'google_play',
        entitled: false,
        verifiedAt: null,
      },
      now
    ),
    true
  );

  assert.equal(
    hasActiveEntitlement(
      {
        status: 'grace_period',
        planId: 'rizz_voice_monthly',
        productTitle: 'Rizz Voice Monthly',
        autoRenewing: true,
        expiresAt: past,
        graceEndsAt: future,
        purchaseToken: 't3',
        provider: 'google_play',
        entitled: false,
        verifiedAt: null,
      },
      now
    ),
    true
  );

  assert.equal(
    hasActiveEntitlement(
      {
        status: 'revoked',
        planId: 'rizz_voice_monthly',
        productTitle: 'Rizz Voice Monthly',
        autoRenewing: false,
        expiresAt: future,
        graceEndsAt: null,
        purchaseToken: 't4',
        provider: 'google_play',
        entitled: false,
        verifiedAt: null,
      },
      now
    ),
    false
  );

  const unpaidUsage = computeDailyUsage(false, 0, '2026-11-28', now);
  assert.equal(unpaidUsage.dailyLimit, 0);
  assert.equal(unpaidUsage.remainingToday, 0);
  assert.equal(unpaidUsage.unlimited, false);

  const paidUsage = computeDailyUsage(true, 12, '2026-11-28', now);
  assert.equal(paidUsage.dailyLimit, DAILY_PAID_TURN_LIMIT);
  assert.equal(paidUsage.unlimited, true);
  assert.equal(paidUsage.remainingToday, -1);

  assert.equal(MAX_TALK_SESSION_SECONDS, 300);
  assert.equal(formatSessionTimer(300), '05:00');
  assert.equal(formatSessionTimer(30), '00:30');
  assert.equal(formatSessionTimer(5), '00:05');
  assert.equal(formatSessionTimer(0), '00:00');
});

test('personalizes coach prompts and previews', () => {
  const preview = getPersonalizedStylePreview('brutally_honest', 'over_texting', 'Devon');
  assert.match(preview, /Devon/);
  assert.match(preview, /follow-up text|dignity/i);

  const instruction = getCoachSystemInstruction('straight_talk', 'coaching', undefined, {
    name: 'Devon Brooks',
    onboardingProfile: {
      goal: 'better_dates_flirting',
      friction: 'overthinking',
    },
  });
  assert.match(instruction, /first name is Devon/i);
  assert.match(instruction, /Better dates & respectful flirting/i);
  assert.match(instruction, /I overthink before I speak/i);
});
