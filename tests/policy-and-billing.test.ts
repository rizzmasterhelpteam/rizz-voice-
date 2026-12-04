import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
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
import { RizzVoiceStore } from '../server/store';
import { createApiRouter } from '../server/handler';

async function startTestApp(opts?: { allowDevPreviewBilling?: boolean }) {
  const store = new RizzVoiceStore({ filePath: null, seedDemoAccounts: false });
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      store,
      allowDevPreviewBilling: opts?.allowDevPreviewBilling ?? true,
      aiOverrides: {
        generateCoachReply: async ({ userMessage }) => ({
          reply: `Grounded reply to: ${userMessage}`,
          expression: 'straight_talk',
          observation: 'You were honest about what happened.',
          improvement: 'Give them space now.',
          exampleLine: 'Hey, hope your week is going well.',
        }),
        generatePracticeTurn: async () => ({
          roleplayLine: 'No, go ahead! Have you tried the espresso here?',
          expression: 'playful',
        }),
        generatePracticeFeedback: async () => ({
          feedback: {
            whatWorked: 'You kept your opening light.',
            improvement: 'Ask one follow-up question.',
            exampleLine: 'Is this your usual spot?',
          },
          expression: 'analytical',
        }),
        generateSessionRecap: async () => ({
          topic: 'Break the ice',
          whatHappened: 'You practiced a warm, low-pressure opener.',
          conclusion: 'Keep it relaxed and pause after asking your question.',
          keep: 'Warm opening.',
          improve: 'Pause after asking.',
          nextAttempt: 'Ask one curious question.',
          isShortSession: false,
        }),
        synthesizeCoachSpeech: async () => null,
      },
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { status: res.status, data };
  };

  return {
    store,
    call,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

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

test('hard paywall server enforcement, purchase lifecycle, unlimited paid sessions, and custom practice', async () => {
  const { call, store, close } = await startTestApp({ allowDevPreviewBilling: true });
  try {
    // 1. New user signup (with legacy profile 'wingman') starts UNSUBSCRIBED
    const signup = await call('POST', '/api/auth/signup', {
      name: 'Jordan',
      email: 'jordan@example.com',
      password: 'Password123!',
      adultConfirmed: true,
      termsAccepted: true,
      profile: 'wingman',
    });
    assert.equal(signup.status, 201);
    const token = String(signup.data.token);
    const user = signup.data.user as Record<string, unknown>;
    assert.equal(user.intensity, 'brutally_honest');
    assert.equal((user.subscription as Record<string, unknown>).entitled, false);

    // 2. Unpaid user is BLOCKED on Live token, coach turn, practice turn, practice feedback, recap
    assert.equal((await call('POST', '/api/live/token', { mode: 'coaching' }, token)).status, 402);
    assert.equal(
      (await call('POST', '/api/coach/turn', { message: 'Hello', history: [] }, token)).status,
      402
    );
    assert.equal(
      (
        await call(
          'POST',
          '/api/practice/turn',
          { scenarioId: 'break_the_ice', message: 'Hi there', history: [] },
          token
        )
      ).status,
      402
    );
    assert.equal(
      (
        await call(
          'POST',
          '/api/practice/feedback',
          { scenarioId: 'break_the_ice', history: [], inputChannel: 'text' },
          token
        )
      ).status,
      402
    );

    // 3. Unpaid user RETAINS access to account settings, saved sessions, export, and reporting
    assert.equal((await call('GET', '/api/sessions', undefined, token)).status, 200);
    assert.equal((await call('GET', '/api/account/export', undefined, token)).status, 200);
    assert.equal(
      (await call('PATCH', '/api/account/profile', { intensity: 'straight_talk' }, token)).status,
      200
    );

    // 4. Canceled purchase does NOT unlock access
    const canceled = await call(
      'POST',
      '/api/billing/verify-purchase',
      { planId: 'rizz_voice_monthly', purchaseState: 'canceled', provider: 'developer_preview' },
      token
    );
    assert.equal(canceled.status, 200);
    assert.equal(canceled.data.unlocked, false);
    assert.equal((await call('POST', '/api/live/token', { mode: 'coaching' }, token)).status, 402);

    // 5. Pending purchase does NOT unlock access
    const pending = await call(
      'POST',
      '/api/billing/verify-purchase',
      {
        planId: 'rizz_voice_monthly',
        purchaseState: 'pending',
        purchaseToken: 'tok_pending_1',
        provider: 'developer_preview',
      },
      token
    );
    assert.equal(pending.status, 200);
    assert.equal(pending.data.unlocked, false);
    assert.equal((await call('POST', '/api/live/token', { mode: 'coaching' }, token)).status, 402);

    // 6. Verified purchase unlocks coaching and Live token minting
    const verified = await call(
      'POST',
      '/api/billing/verify-purchase',
      {
        planId: 'rizz_voice_monthly',
        purchaseState: 'purchased',
        purchaseToken: 'tok_verified_jordan',
        provider: 'developer_preview',
      },
      token
    );
    assert.equal(verified.status, 200);
    assert.equal(verified.data.unlocked, true);

    const liveTok = await call('POST', '/api/live/token', { mode: 'coaching' }, token);
    assert.equal(liveTok.status, 200);
    assert.ok(typeof liveTok.data.token === 'string');

    const turnRes = await call(
      'POST',
      '/api/coach/turn',
      { message: 'I freeze because I am scared of rejection.', history: [] },
      token
    );
    assert.equal(turnRes.status, 200);
    assert.equal((turnRes.data.usage as Record<string, unknown>).usedToday, 1);
    assert.equal((turnRes.data.usage as Record<string, unknown>).unlimited, true);

    // 7. Restoration binds to owner account and rejects hijacking by a second user
    const otherSignup = await call('POST', '/api/auth/signup', {
      name: 'Taylor',
      email: 'taylor@example.com',
      password: 'Password123!',
      adultConfirmed: true,
      termsAccepted: true,
    });
    const otherToken = String(otherSignup.data.token);
    const hijack = await call(
      'POST',
      '/api/billing/restore',
      { purchaseToken: 'tok_verified_jordan' },
      otherToken
    );
    assert.equal(hijack.status, 409);

    const ownRestore = await call(
      'POST',
      '/api/billing/restore',
      { purchaseToken: 'tok_verified_jordan' },
      token
    );
    assert.equal(ownRestore.status, 200);
    assert.equal(ownRestore.data.restored, true);

    // 8. Canceled renewal RETAINS access until verified paid period ends
    const cancelRenew = await call(
      'POST',
      '/api/billing/lifecycle',
      { event: 'cancel_renewal' },
      token
    );
    assert.equal(cancelRenew.status, 200);
    assert.equal(
      ((cancelRenew.data.user as Record<string, unknown>).subscription as Record<string, unknown>)
        .status,
      'canceled_active'
    );
    assert.equal((await call('POST', '/api/live/token', { mode: 'coaching' }, token)).status, 200);

    // 9. Paid users have unlimited sessions/turns (not blocked after 60+ turns)
    const jordanRecord = store.getUserByEmail('jordan@example.com')!;
    jordanRecord.usedToday = 120;
    const unlimitedTurn = await call(
      'POST',
      '/api/coach/turn',
      { message: 'Still practicing!', history: [] },
      token
    );
    assert.equal(unlimitedTurn.status, 200);
    assert.equal((unlimitedTurn.data.usage as Record<string, unknown>).unlimited, true);

    // 9b. Custom practice scenario works end-to-end for entitled users
    const customPracticeTurn = await call(
      'POST',
      '/api/practice/turn',
      {
        scenarioId: 'custom',
        customScenario: {
          title: 'Asking my crush out',
          settingDescription: 'We just finished studying at the library.',
          openingLine: 'That study session actually went by fast!',
        },
        message: 'Want to grab coffee after this?',
        history: [],
      },
      token
    );
    assert.equal(customPracticeTurn.status, 200);
    assert.ok(typeof customPracticeTurn.data.roleplayLine === 'string');

    const customFeedback = await call(
      'POST',
      '/api/practice/feedback',
      {
        scenarioId: 'custom',
        customScenario: {
          title: 'Asking my crush out',
          settingDescription: 'We just finished studying at the library.',
        },
        history: [
          { id: '1', role: 'user', text: 'Want to grab coffee after this?', timestamp: new Date().toISOString() },
        ],
        inputChannel: 'text',
      },
      token
    );
    assert.equal(customFeedback.status, 200);

    const recapRes = await call(
      'POST',
      '/api/sessions/recap',
      {
        turns: [
          { id: '1', role: 'user', text: 'I asked her for coffee.', timestamp: new Date().toISOString() },
        ],
        mode: 'coaching',
      },
      token
    );
    assert.equal(recapRes.status, 200);
    assert.ok(typeof (recapRes.data.recap as Record<string, unknown>).whatHappened === 'string');
    assert.ok(typeof (recapRes.data.recap as Record<string, unknown>).conclusion === 'string');

    // 10. Revoked or expired subscription immediately blocks protected coaching while keeping data access
    const revoked = await call('POST', '/api/billing/lifecycle', { event: 'revoke' }, token);
    assert.equal(revoked.status, 200);
    assert.equal((await call('POST', '/api/live/token', { mode: 'coaching' }, token)).status, 402);
    assert.equal((await call('GET', '/api/sessions', undefined, token)).status, 200);
    assert.equal((await call('GET', '/api/account/export', undefined, token)).status, 200);
  } finally {
    await close();
  }
});

test('production billing configuration strictly forbids developer preview billing bypass', async () => {
  const { call, close } = await startTestApp({ allowDevPreviewBilling: false });
  try {
    const signup = await call('POST', '/api/auth/signup', {
      name: 'Casey',
      email: 'casey@example.com',
      password: 'Password123!',
      adultConfirmed: true,
      termsAccepted: true,
    });
    const token = String(signup.data.token);

    const bypassAttempt = await call(
      'POST',
      '/api/billing/verify-purchase',
      { planId: 'rizz_voice_monthly', purchaseState: 'purchased', provider: 'developer_preview' },
      token
    );
    assert.equal(bypassAttempt.status, 403);
    assert.equal((await call('POST', '/api/live/token', { mode: 'coaching' }, token)).status, 402);
  } finally {
    await close();
  }
});

test('persistent HttpOnly session cookie survives server restart, enforces CSRF guard, and revokes on signout', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpFile = path.join(os.tmpdir(), `rizz-voice-persist-${Date.now()}.json`);

  const startWithStore = async (store: RizzVoiceStore) => {
    const app = express();
    app.use(express.json());
    app.use('/api', createApiRouter({ store, allowDevPreviewBilling: true }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  try {
    // Boot #1: Sign up and capture the Set-Cookie header
    const store1 = new RizzVoiceStore({
      filePath: tmpFile,
      signingSecret: 'boot-secret-1',
      seedDemoAccounts: false,
    });
    const srv1 = await startWithStore(store1);
    let sessionCookiePair = '';
    try {
      const signupRes = await fetch(`${srv1.baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'RizzVoice' },
        body: JSON.stringify({
          name: 'Morgan',
          email: 'morgan@example.com',
          password: 'Password123!',
          adultConfirmed: true,
          termsAccepted: true,
        }),
      });
      assert.equal(signupRes.status, 201);
      const setCookie = signupRes.headers.get('set-cookie') || '';
      assert.match(setCookie, /rizz_voice_session=[^;]+/);
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /Secure/i);
      assert.match(setCookie, /SameSite=None/i);
      assert.match(setCookie, /Partitioned/i);
      sessionCookiePair = setCookie.split(';')[0];
    } finally {
      await srv1.close();
    }

    // Boot #2: Fresh store loaded from same file with a DIFFERENT signingSecret (simulating server restart)
    const store2 = new RizzVoiceStore({
      filePath: tmpFile,
      signingSecret: 'boot-secret-2-different',
      seedDemoAccounts: false,
    });
    const srv2 = await startWithStore(store2);
    try {
      // GET /api/auth/me works with cookie alone (no Bearer token)
      const meRes = await fetch(`${srv2.baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookiePair },
      });
      assert.equal(meRes.status, 200);
      const meData = (await meRes.json()) as { user: { email: string } };
      assert.equal(meData.user.email, 'morgan@example.com');

      // Cookie-authenticated mutation WITHOUT X-Requested-With or same-host Origin is rejected (CSRF 403)
      const csrfBlocked = await fetch(`${srv2.baseUrl}/api/account/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookiePair,
          Origin: 'https://evil.example.net',
        },
        body: JSON.stringify({ name: 'Mallory' }),
      });
      assert.equal(csrfBlocked.status, 403);

      // Cookie-authenticated mutation WITH X-Requested-With succeeds
      const csrfOk = await fetch(`${srv2.baseUrl}/api/account/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookiePair,
          'X-Requested-With': 'RizzVoice',
        },
        body: JSON.stringify({ name: 'Morgan Updated' }),
      });
      assert.equal(csrfOk.status, 200);

      // Sign out revokes the persisted session immediately
      const signoutRes = await fetch(`${srv2.baseUrl}/api/auth/signout`, {
        method: 'POST',
        headers: {
          Cookie: sessionCookiePair,
          'X-Requested-With': 'RizzVoice',
        },
      });
      assert.equal(signoutRes.status, 200);
      assert.match(signoutRes.headers.get('set-cookie') || '', /Max-Age=0/i);

      // Old cookie is now rejected with 401
      const afterSignout = await fetch(`${srv2.baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookiePair },
      });
      assert.equal(afterSignout.status, 401);
    } finally {
      await srv2.close();
    }
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup
    }
  }
});

test('personalized onboarding profile persists safely and personalizes coach prompts and previews', async () => {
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

  const { call, close } = await startTestApp({ allowDevPreviewBilling: true });
  try {
    const signup = await call('POST', '/api/auth/signup', {
      name: 'Devon Brooks',
      email: 'devon@example.com',
      password: 'Password123!',
      adultConfirmed: true,
      termsAccepted: true,
    });
    assert.equal(signup.status, 201);
    const token = String(signup.data.token);

    const updated = await call(
      'PATCH',
      '/api/account/profile',
      {
        intensity: 'brutally_honest',
        onboardingCompleted: true,
        onboardingProfile: {
          goal: 'handle_rejection',
          friction: 'over_texting',
        },
      },
      token
    );
    assert.equal(updated.status, 200);
    const savedUser = updated.data.user as {
      onboardingCompleted: boolean;
      intensity: string;
      onboardingProfile?: { goal?: string; friction?: string };
    };
    assert.equal(savedUser.onboardingCompleted, true);
    assert.equal(savedUser.intensity, 'brutally_honest');
    assert.equal(savedUser.onboardingProfile?.goal, 'handle_rejection');
    assert.equal(savedUser.onboardingProfile?.friction, 'over_texting');
  } finally {
    await close();
  }
});


