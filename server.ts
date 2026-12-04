import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { Modality, type LiveServerMessage } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { RizzVoiceStore } from './server/store';
import { createApiRouter } from './server/handler';
import { getGeminiLiveClient } from './server/gemini';
import {
  getCoachSystemInstruction,
  hasActiveEntitlement,
  normalizeIntensity,
} from './src/lib/policy';
import type { PracticeScenarioId } from './src/types';

process.on('unhandledRejection', (reason) => {
  console.error('[Rizz Voice] Unhandled rejection recovered:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Rizz Voice] Uncaught exception recovered:', err);
});

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer(): Promise<void> {
  const app = express();
  const store = new RizzVoiceStore();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '12mb' }));

  // Cache static coach sprites & media aggressively so onboarding and action transitions render instantaneously
  app.use(
    '/assets',
    express.static(path.resolve(process.cwd(), 'public/assets'), {
      maxAge: '7d',
      immutable: true,
    })
  );

  // Mount Rizz Voice backend API
  app.use('/api', createApiRouter({ store }));

  const server = http.createServer(app);

  // WebSocket bridge for Gemini Live voice sessions (/ws/live)
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws/live') {
      // Allow Vite or other non-/ws/live sockets to be handled normally or closed cleanly
      return;
    }

    const token = url.searchParams.get('token') || '';
    const payload = store.verifyToken<{
      typ?: string;
      sub?: string;
      intensity?: string;
      mode?: 'coaching' | 'practice';
      scenarioId?: PracticeScenarioId | null;
      exp?: number;
    }>(token);

    if (!payload || payload.typ !== 'live' || !payload.sub) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const user = store.getUserById(payload.sub);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const pub = store.toPublicUser(user);
    if (!hasActiveEntitlement(pub.subscription)) {
      socket.write('HTTP/1.1 402 Payment Required\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, { user, payload });
    });
  });

  wss.on(
    'connection',
    async (
      clientWs: WebSocket,
      _req: http.IncomingMessage,
      context: {
        user: NonNullable<ReturnType<RizzVoiceStore['getUserById']>>;
        payload: {
          sub: string;
          intensity?: string;
          mode?: 'coaching' | 'practice';
          scenarioId?: PracticeScenarioId | null;
          exp?: number;
        };
      }
    ) => {
      const { user, payload } = context;
      let liveSession: Awaited<ReturnType<ReturnType<typeof getGeminiLiveClient>['live']['connect']>> | null = null;
      let closed = false;

      const sendJson = (obj: Record<string, unknown>) => {
        if (!closed && clientWs.readyState === clientWs.OPEN) {
          clientWs.send(JSON.stringify(obj));
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(entitlementInterval);
        if (liveSession) {
          try {
            liveSession.close();
          } catch {
            // ignore close error
          }
          liveSession = null;
        }
      };

      // Enforce bounded token lifetime and active subscription continuously during live session
      const entitlementInterval = setInterval(() => {
        const freshUser = store.getUserById(user.id);
        const nowSec = Math.floor(Date.now() / 1000);
        if (!freshUser || !store.toPublicUser(freshUser).subscription.entitled) {
          sendJson({
            type: 'error',
            code: 'SUBSCRIPTION_REQUIRED',
            message: 'Your subscription access ended. Renew to continue live voice coaching.',
          });
          clientWs.close(4402, 'SUBSCRIPTION_REQUIRED');
          cleanup();
          return;
        }
        if (payload.exp && nowSec >= payload.exp) {
          sendJson({
            type: 'session_expired',
            code: 'SESSION_EXPIRED',
            message: 'Live voice session timed out. Reconnect to continue.',
          });
          clientWs.close(4408, 'SESSION_EXPIRED');
          cleanup();
        }
      }, 5000);

      clientWs.on('close', cleanup);
      clientWs.on('error', cleanup);

      try {
        const ai = getGeminiLiveClient();
        const intensity = normalizeIntensity(payload.intensity ?? user.intensity);
        const systemInstruction = getCoachSystemInstruction(
          intensity,
          payload.mode === 'practice' ? 'practice' : 'coaching',
          payload.scenarioId ?? undefined,
          { name: user.name, onboardingProfile: user.onboardingProfile }
        );

        let readySent = false;
        const emitReadyOnce = () => {
          if (readySent || closed) return;
          readySent = true;
          sendJson({
            type: 'ready',
            model: 'gemini-3.8-live',
            intensity,
            mode: payload.mode ?? 'coaching',
          });
        };

        let receivedAudioOrTextThisTurn = false;

        liveSession = await ai.live.connect({
          model: 'gemini-3.8-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Fenrir' } },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              // Wait until ai.live.connect resolves (setupComplete) and message listener is bound
            },
            onmessage: (message: LiveServerMessage) => {
              if (closed) return;
              const sc = message.serverContent;
              if (sc?.inputTranscription?.text) {
                sendJson({ type: 'input_transcript', text: sc.inputTranscription.text });
              }
              if (sc?.outputTranscription?.text) {
                receivedAudioOrTextThisTurn = true;
                sendJson({ type: 'output_transcript', text: sc.outputTranscription.text });
              }
              for (const part of sc?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  receivedAudioOrTextThisTurn = true;
                  sendJson({ type: 'audio', data: part.inlineData.data, sampleRate: 24000 });
                }
              }
              if (sc?.interrupted) {
                receivedAudioOrTextThisTurn = false;
                sendJson({ type: 'interrupted' });
              }
              if (sc?.turnComplete) {
                if (receivedAudioOrTextThisTurn) {
                  receivedAudioOrTextThisTurn = false;
                  const quota = store.consumeDailyTurnAtomic(user.id);
                  if (!quota.ok) {
                    sendJson({
                      type: 'error',
                      code: quota.code,
                      message: 'Active subscription required.',
                    });
                    clientWs.close(4402, quota.code);
                    cleanup();
                    return;
                  }
                  sendJson({ type: 'usage', usage: store.toPublicUser(user).usage });
                }
                sendJson({ type: 'turn_complete' });
              }
            },
            onerror: (err: unknown) => {
              console.error('[Rizz Voice] Gemini 3.8 Live upstream error:', err);
              sendJson({
                type: 'error',
                code: 'PROVIDER_UNAVAILABLE',
                message: 'Live voice connection dropped. Tap retry or switch to keyboard.',
              });
            },
            onclose: (ev: unknown) => {
              if (!closed) {
                const closeReason =
                  ev && typeof ev === 'object' && 'reason' in ev ? String((ev as { reason?: string }).reason || '') : '';
                if (closeReason) {
                  console.warn('[Rizz Voice] Gemini 3.8 Live upstream closed:', closeReason);
                }
                sendJson({ type: 'closed', reason: closeReason });
                try {
                  clientWs.close(1000, 'UPSTREAM_CLOSED');
                } catch {
                  // ignore
                }
                cleanup();
              }
            },
          },
        });

        if (closed) {
          try {
            liveSession.close();
          } catch {
            // ignore
          }
          liveSession = null;
          return;
        }

        clientWs.on('message', (raw) => {
          if (!liveSession || closed) return;
          try {
            const msg = JSON.parse(raw.toString()) as {
              type?: string;
              audio?: string;
              text?: string;
            };

            if (msg.type === 'audio' && typeof msg.audio === 'string' && msg.audio.length > 0) {
              liveSession.sendRealtimeInput({
                audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
              });
            } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
              liveSession.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: msg.text.trim().slice(0, 1500) }] }],
                turnComplete: true,
              });
            } else if (msg.type === 'audio_end') {
              liveSession.sendRealtimeInput({ audioStreamEnd: true });
            }
          } catch {
            // Ignore malformed client frames or closed upstream socket
          }
        });

        // Emit ready only after setupComplete and clientWs message handler is attached
        emitReadyOnce();
      } catch (err) {
        console.error('[Rizz Voice] Failed to open Gemini 3.8 Live session:', err);
        sendJson({
          type: 'error',
          code: 'PROVIDER_UNAVAILABLE',
          message:
            err instanceof Error && err.message.includes('GEMINI_API_KEY')
              ? 'Live voice service requires a configured Gemini API key.'
              : 'Unable to start Gemini Live voice right now. You can retry or switch to keyboard.',
        });
        try {
          clientWs.close(1011, 'PROVIDER_UNAVAILABLE');
        } catch {
          // ignore
        }
        cleanup();
      }
    }
  );

  // Serve Vite dev middleware in development or built dist/ in production
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Rizz Voice server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Rizz Voice server:', err);
  process.exit(1);
});
