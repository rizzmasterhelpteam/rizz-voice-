import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApiApp } from '../server/app';
import { testerExpiry, testerUsage, type VoiceStore } from '../server/supabase-store';
import { generateCoachReply, mintLiveCredential } from '../server/gemini';
import type { SavedSession, UserProfile } from '../src/types';

const tester = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

function user(id: string): UserProfile {
  return {
    id, name: 'Tester', email: 'tester@example.com', emailVerified: true,
    adultConfirmedAt: null, termsAcceptedAt: null, intensity: 'straight_talk', onboardingCompleted: true,
    preferences: { captions: true, spokenReplies: true, reducedMotion: false, saveTranscripts: true, microphoneConsentGranted: true },
    subscription: {
      status: 'none', planId: null, productTitle: null, autoRenewing: false, expiresAt: null, graceEndsAt: null,
      purchaseToken: null, provider: null, entitled: false, verifiedAt: null,
    },
    usage: testerUsage(0, id === tester), createdAt: '2026-01-01T00:00:00Z',
  };
}

test('tester access requires the exact account and supports an optional expiry', () => {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const expires = '2026-12-05T00:00:00Z';
  const env = { AI_TESTER_USER_ID: tester, AI_TESTER_EXPIRES_AT: expires };
  assert.equal(testerExpiry(user(tester), env, now), Date.parse(expires));
  assert.equal(testerExpiry(user(tester), { AI_TESTER_USER_ID: tester }, now), Infinity);
  assert.equal(testerExpiry(user(other), { AI_TESTER_USER_ID: tester }, now), null);
  assert.equal(testerExpiry(user(other), env, now), null);
  assert.equal(testerExpiry({ ...user(tester), emailVerified: false }, env, now), null);
  assert.equal(testerExpiry(user(tester), env, Date.parse(expires)), null);
});

test('production API protects accounts, gates AI, and shares usage across text and Live', async (t) => {
  const oldTester = process.env.AI_TESTER_USER_ID;
  const oldExpiry = process.env.AI_TESTER_EXPIRES_AT;
  process.env.AI_TESTER_USER_ID = tester;
  process.env.AI_TESTER_EXPIRES_AT = new Date(Date.now() + 600_000).toISOString();
  t.after(() => {
    if (oldTester === undefined) delete process.env.AI_TESTER_USER_ID;
    else process.env.AI_TESTER_USER_ID = oldTester;
    if (oldExpiry === undefined) delete process.env.AI_TESTER_EXPIRES_AT;
    else process.env.AI_TESTER_EXPIRES_AT = oldExpiry;
  });

  let count = 0;
  let geminiConfigured = false;
  const sessions = new Map<string, SavedSession>();
  const notes = new Map<string, string>();
  const store: VoiceStore = {
    health: async () => true,
    authenticate: async (token) => token === 'tester' ? user(tester) : token === 'other' ? user(other) : null,
    updateProfile: async (profile, patch) => ({ ...profile, ...patch, preferences: { ...profile.preferences, ...patch.preferences } }),
    reserveAi: async (id) => {
      assert.equal(id, tester);
      return count < 30 ? ++count : null;
    },
    listSessions: async (id) => [...sessions.values()].filter((session) => session.userId === id),
    saveSession: async (session) => { sessions.set(session.id, session); return session; },
    deleteSessions: async (owner, id) => id && sessions.get(id)?.userId === owner && sessions.delete(id) ? 1 : 0,
    getNotes: async (id) => ({ note: notes.get(id) ?? '', updatedAt: null }),
    saveNotes: async (id, note) => { notes.set(id, note); return { note, updatedAt: null }; },
    exportData: async (profile) => ({ profile, notes: notes.get(profile.id) }),
    deleteAccount: async (profile, password) => {
      if (password !== 'known-fixture-password') return false;
      notes.delete(profile.id);
      return true;
    },
    addReport: async () => 'test-report',
  };
  const app = createApiApp({
    store, geminiConfigured: () => geminiConfigured,
    aiOverrides: {
      generateCoachReply: async () => ({ reply: 'Mock reply', expression: 'straight_talk', observation: '', improvement: '', exampleLine: '' }),
      mintLiveCredential: async (request) => {
        assert.equal(request.mode, 'coaching');
        assert.equal(request.intensity, 'straight_talk');
        assert.equal(request.userContext.name, 'Tester');
        assert.ok(request.expiresAt.getTime() - Date.now() <= 300_000);
        return { token: 'auth_tokens/example', model: 'gemini-3.8-live' };
      },
    },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address() as { port: number };
  const call = async (route: string, method = 'GET', token?: string, body?: object) => {
    const res = await fetch('http://127.0.0.1:' + address.port + '/api' + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  assert.deepEqual((await call('/health')).body, { ok: true, databaseReachable: true, geminiKeyPresent: false });
  assert.equal((await call('/auth/me')).status, 401);
  assert.equal((await call('/auth/me', 'GET', 'bogus')).status, 401);
  assert.equal((await call('/coach/turn', 'POST', 'other', { message: 'hello' })).status, 402);
  assert.equal((await call('/coach/turn', 'POST', 'tester', { message: 'hello' })).body.code, 'PROVIDER_UNCONFIGURED');
  assert.equal(count, 0);
  assert.equal((await call('/billing/verify-purchase', 'POST', 'tester', {})).status, 503);
  assert.equal((await call('/billing/restore', 'POST', 'tester', {})).status, 503);
  assert.equal((await call('/billing/lifecycle', 'POST', 'tester', {})).status, 403);
  geminiConfigured = true;
  const typed = await call('/coach/turn', 'POST', 'tester', { message: 'hello', spokenReplies: false });
  assert.equal(typed.status, 200);
  assert.equal(typed.body.reply, 'Mock reply');
  assert.equal(typed.body.usage.remainingToday, 29);
  const live = await call('/live/token', 'POST', 'tester', { systemInstruction: 'untrusted' });
  assert.equal(live.status, 200);
  assert.equal(live.body.model, 'gemini-3.8-live');
  assert.equal(live.body.usage.remainingToday, 28);
  count = 30;
  assert.equal((await call('/live/token', 'POST', 'tester', {})).status, 429);
  assert.equal((await call('/sessions/recap', 'POST', 'tester', {})).status, 429);

  const saved = await call('/sessions', 'POST', 'tester', { id: other, title: 'Private' });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.session.userId, tester);
  assert.notEqual(saved.body.session.id, other);
  assert.deepEqual((await call('/sessions', 'GET', 'other')).body.sessions, []);
  assert.equal((await call('/sessions/' + saved.body.session.id, 'DELETE', 'other')).status, 404);
  assert.equal((await call('/sessions/' + saved.body.session.id, 'DELETE', 'tester')).status, 200);

  assert.equal((await call('/account/notes')).status, 401);
  assert.equal((await call('/account/notes', 'PUT', 'tester', { note: 'x'.repeat(4001) })).status, 400);
  const note = await call('/account/notes', 'PUT', 'tester', { userId: other, note: ' A private reminder ' });
  assert.equal(note.body.note, 'A private reminder');
  assert.equal((await call('/account/notes', 'GET', 'other')).body.note, '');
  assert.equal((await call('/account/export', 'GET', 'tester')).body.notes, 'A private reminder');
  assert.equal((await call('/account/delete', 'POST', 'tester', { confirmed: false, password: 'known-fixture-password' })).status, 400);
  assert.equal((await call('/account/delete', 'POST', 'tester', { confirmed: true, password: 'wrong' })).status, 400);
  assert.equal((await call('/account/delete', 'POST', 'tester', { confirmed: true, password: 'known-fixture-password' })).status, 200);
  assert.equal(notes.has(tester), false);
});

test('Gemini requests select Flash-Lite and lock one Live session to the server policy', async (t) => {
  const original = globalThis.fetch;
  const oldKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'fixture-key';
  t.after(() => {
    globalThis.fetch = original;
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldKey;
  });
  const calls: Array<{ url: string; body: any }> = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push({ url: request.url, body: await request.json() });
    return request.url.includes('auth_tokens')
      ? Response.json({ name: 'auth_tokens/test' })
      : Response.json({ candidates: [{ content: { parts: [{ text: '{"reply":"A reply"}' }] } }] });
  };
  await generateCoachReply({ userMessage: 'A test', history: [], intensity: 'straight_talk', inputChannel: 'text' });
  const expiresAt = new Date(Date.now() + 240_000);
  await mintLiveCredential({ intensity: 'straight_talk', mode: 'coaching', userContext: { name: 'Tester' }, expiresAt });
  assert.match(calls[0].url, /models\/gemini-3\.1-flash-lite:generateContent/);
  assert.match(calls[1].url, /v1beta\/auth_tokens/);
  const credential = calls[1].body;
  assert.equal(credential.uses, 1);
  assert.equal(credential.expireTime, expiresAt.toISOString());
  assert.equal(credential.bidiGenerateContentSetup.model, 'models/gemini-3.8-live');
  assert.deepEqual(credential.bidiGenerateContentSetup.generationConfig.responseModalities, ['AUDIO']);
  assert.ok(credential.bidiGenerateContentSetup.systemInstruction);
});
