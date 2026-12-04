import { GoogleGenAI, Modality, Type, type LiveServerMessage } from '@google/genai';
import type {
  CoachExpression,
  CoachIntensity,
  ConversationTurn,
  CustomPracticeScenarioInput,
  OnboardingProfile,
  PracticeFeedback,
  PracticeScenarioId,
  SessionRecap,
} from '../src/types.js';
import {
  getCoachSystemInstruction,
  getScenarioById,
  validateExpressionTag,
} from '../src/lib/policy.js';

function parseModelJson<T>(raw: string | undefined): Partial<T> {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return {};
  try {
    const parsed: unknown = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? (parsed as Partial<T>) : {};
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Partial<T>) : {};
      } catch {
        return {};
      }
    }
    return {};
  }
}

export const TEXT_MODEL = 'gemini-3.1-flash-lite';
export const LIVE_MODEL = 'gemini-3.8-live';

function generateStructuredContent(
  ai: GoogleGenAI,
  contents: string,
  config: { systemInstruction: string; responseSchema: Record<string, unknown> },
) {
  return ai.models.generateContent({
    model: TEXT_MODEL,
    contents,
    config: {
      abortSignal: AbortSignal.timeout(12_000),
      systemInstruction: config.systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: config.responseSchema,
    },
  });
}

export function hasGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export async function mintLiveCredential(params: {
  intensity: CoachIntensity;
  mode: 'coaching' | 'practice';
  scenarioId?: PracticeScenarioId;
  customScenario?: CustomPracticeScenarioInput;
  userContext: { name: string; onboardingProfile?: OnboardingProfile };
  expiresAt: Date;
}): Promise<{ token: string; model: string }> {
  const systemInstruction = getCoachSystemInstruction(params.intensity, params.mode, params.scenarioId, {
    ...params.userContext,
    customScenario: params.customScenario,
  });
  const token = await getGeminiLiveClient().authTokens.create({
    config: {
      uses: 1,
      expireTime: params.expiresAt.toISOString(),
      newSessionExpireTime: new Date(Math.min(Date.now() + 60_000, params.expiresAt.getTime() - 1000)).toISOString(),
      liveConnectConstraints: {
        model: LIVE_MODEL,
        config: {
          systemInstruction,
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Fenrir' } } },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      },
      httpOptions: { timeout: 12_000 },
    },
  });
  if (!token.name) throw new Error('Gemini did not return a Live credential.');
  return { token: token.name, model: LIVE_MODEL };
}

let cachedClient: GoogleGenAI | null = null;
let cachedLiveClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

/**
 * Live API (gemini-3.8-live BidiGenerateContent WebSocket) requires apiVersion: 'v1beta'.
 */
export function getGeminiLiveClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  if (!cachedLiveClient) {
    cachedLiveClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedLiveClient;
}

export interface CoachReplyResult {
  reply: string;
  expression: CoachExpression;
  observation: string;
  improvement: string;
  exampleLine: string;
}

export async function generateCoachReply(params: {
  intensity: CoachIntensity;
  userMessage: string;
  history: ConversationTurn[];
  inputChannel: 'voice' | 'text';
  userContext?: { name?: string; onboardingProfile?: OnboardingProfile };
}): Promise<CoachReplyResult> {
  const ai = getGeminiClient();
  const systemInstruction =
    getCoachSystemInstruction(params.intensity, 'coaching', undefined, params.userContext) +
    (params.inputChannel === 'text'
      ? '\nThe user typed this message as text. Do not comment on vocal tone, volume, or pacing.'
      : '\nThe user spoke this message aloud.');

  const recentTranscript = params.history
    .slice(-8)
    .map((t) => `${t.role === 'user' ? 'User' : 'Coach'}: ${t.text}`)
    .join('\n');

  const prompt = [
    recentTranscript ? `Recent conversation:\n${recentTranscript}\n` : '',
    `User's latest message: "${params.userMessage}"`,
    'Respond naturally as the Rizz Voice AI coach in 2-4 crisp sentences suitable for speaking aloud.',
    'Choose one fitting expression from: straight_talk, analytical, encouraging, playful, sarcastic, speaking.',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await generateStructuredContent(ai, prompt, {
    systemInstruction,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        reply: { type: Type.STRING, description: 'Natural 2-4 sentence spoken coaching reply.' },
        expression: {
          type: Type.STRING,
          description:
            'One of: straight_talk, analytical, encouraging, playful, sarcastic, speaking.',
        },
        observation: {
          type: Type.STRING,
          description: 'Short observation grounded in the user words.',
        },
        improvement: {
          type: Type.STRING,
          description: 'One practical improvement.',
        },
        exampleLine: {
          type: Type.STRING,
          description: 'One concise example line or retry prompt.',
        },
      },
      required: ['reply', 'expression', 'observation', 'improvement', 'exampleLine'],
    },
  });

  const parsed = parseModelJson<CoachReplyResult>(response.text);

  return {
    reply:
      typeof parsed.reply === 'string' && parsed.reply.trim()
        ? parsed.reply.trim()
        : 'Give yourself one breath and say the direct version in one honest sentence. Want to try that again?',
    expression: validateExpressionTag(parsed.expression, 'straight_talk'),
    observation: typeof parsed.observation === 'string' ? parsed.observation.trim() : '',
    improvement: typeof parsed.improvement === 'string' ? parsed.improvement.trim() : '',
    exampleLine: typeof parsed.exampleLine === 'string' ? parsed.exampleLine.trim() : '',
  };
}

export async function generatePracticeTurn(params: {
  intensity: CoachIntensity;
  scenarioId: PracticeScenarioId;
  customScenario?: CustomPracticeScenarioInput;
  userMessage: string;
  history: ConversationTurn[];
  userContext?: { name?: string; onboardingProfile?: OnboardingProfile };
}): Promise<{ roleplayLine: string; expression: CoachExpression }> {
  const ai = getGeminiClient();
  const scenario = getScenarioById(params.scenarioId, params.customScenario);
  const systemInstruction = getCoachSystemInstruction(
    params.intensity,
    'practice',
    params.scenarioId,
    {
      ...params.userContext,
      customScenario: params.customScenario,
    }
  );

  const transcript = params.history
    .slice(-8)
    .map((t) => `${t.role === 'user' ? 'User' : 'Scene Partner'}: ${t.text}`)
    .join('\n');

  const prompt = [
    `Scenario: ${scenario.title} (${scenario.settingTitle})`,
    `Context: ${scenario.settingDescription}`,
    transcript ? `Dialogue so far:\n${transcript}` : '',
    `User says: "${params.userMessage}"`,
    'Reply strictly in-character as the fictional scene partner in 1-2 realistic, grounded sentences.',
  ]
    .filter(Boolean)
    .join('\n');

  const response = await generateStructuredContent(ai, prompt, {
    systemInstruction,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        roleplayLine: {
          type: Type.STRING,
          description: 'In-character 1-2 sentence reply from the fictional conversation partner.',
        },
        expression: {
          type: Type.STRING,
          description: 'One of: playful, analytical, straight_talk, encouraging, sarcastic.',
        },
      },
      required: ['roleplayLine', 'expression'],
    },
  });

  const parsed = parseModelJson<{ roleplayLine?: string; expression?: string }>(response.text);

  return {
    roleplayLine:
      typeof parsed.roleplayLine === 'string' && parsed.roleplayLine.trim()
        ? parsed.roleplayLine.trim()
        : 'Fair enough—what brings you here today?',
    expression: validateExpressionTag(parsed.expression, 'playful'),
  };
}

export async function generatePracticeFeedback(params: {
  intensity: CoachIntensity;
  scenarioId: PracticeScenarioId;
  customScenario?: CustomPracticeScenarioInput;
  history: ConversationTurn[];
  inputChannel: 'voice' | 'text';
  userContext?: { name?: string; onboardingProfile?: OnboardingProfile };
}): Promise<{ feedback: PracticeFeedback; expression: CoachExpression }> {
  const ai = getGeminiClient();
  const scenario = getScenarioById(params.scenarioId, params.customScenario);
  const systemInstruction =
    getCoachSystemInstruction(params.intensity, 'coaching', undefined, params.userContext) +
    '\nYou are stepping out of fictional roleplay to give direct AI coach feedback on the user’s practice exchange.' +
    (params.inputChannel === 'text'
      ? '\nOnly text was provided—never mention vocal tone, volume, or vocal delivery.'
      : '');

  const transcript = params.history
    .map((t) => `${t.role === 'user' ? 'User' : t.role === 'roleplay' ? 'Scene Partner' : 'Coach'}: ${t.text}`)
    .join('\n');

  const prompt = [
    `Practice Scenario: ${scenario.title} — ${scenario.settingTitle}`,
    `Context: ${scenario.settingDescription}`,
    `Exchange:\n${transcript}`,
    'Provide structured, specific, honest coach feedback.',
  ].join('\n');

  const response = await generateStructuredContent(ai, prompt, {
    systemInstruction,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        whatWorked: {
          type: Type.STRING,
          description: 'One concise sentence on what worked, grounded in what the user actually said.',
        },
        improvement: {
          type: Type.STRING,
          description: 'One practical improvement for the next attempt.',
        },
        exampleLine: {
          type: Type.STRING,
          description: 'One natural alternative sentence the user can try.',
        },
        expression: {
          type: Type.STRING,
          description: 'One of: analytical, straight_talk, encouraging, playful.',
        },
      },
      required: ['whatWorked', 'improvement', 'exampleLine', 'expression'],
    },
  });

  const parsed = parseModelJson<PracticeFeedback & { expression?: string }>(response.text);

  return {
    feedback: {
      whatWorked:
        typeof parsed.whatWorked === 'string' && parsed.whatWorked.trim()
          ? parsed.whatWorked.trim()
          : 'You stepped in and gave the other person something concrete to reply to.',
      improvement:
        typeof parsed.improvement === 'string' && parsed.improvement.trim()
          ? parsed.improvement.trim()
          : 'Trim any extra filler and ask one clear, curious question.',
      exampleLine:
        typeof parsed.exampleLine === 'string' && parsed.exampleLine.trim()
          ? parsed.exampleLine.trim()
          : 'Is this your usual spot, or are you trying it out today?',
    },
    expression: validateExpressionTag(parsed.expression, 'analytical'),
  };
}

export async function generateSessionRecap(params: {
  intensity: CoachIntensity;
  mode: 'coaching' | 'practice';
  scenarioId?: PracticeScenarioId;
  customScenario?: CustomPracticeScenarioInput;
  turns: ConversationTurn[];
}): Promise<SessionRecap> {
  const userTurns = params.turns.filter((t) => t.role === 'user');
  const fallbackTopic = params.scenarioId
    ? getScenarioById(params.scenarioId, params.customScenario).title
    : 'Voice coaching session';

  if (userTurns.length === 0) {
    return {
      topic: fallbackTopic,
      whatHappened: 'You opened a quick session to check in with your coach.',
      conclusion: 'Next time, share one real situation or line out loud so we can sharpen it together.',
      keep: 'You opened the session and got set up.',
      improve: 'There were no spoken or typed turns yet, so there is nothing specific to evaluate.',
      nextAttempt: 'Share one real line or situation next time so we can work on it together.',
      isShortSession: true,
    };
  }

  const ai = getGeminiClient();
  const transcript = params.turns
    .map((t) => `${t.role === 'user' ? 'User' : t.role === 'roleplay' ? 'Roleplay' : 'Coach'}: ${t.text}`)
    .join('\n');

  const response = await generateStructuredContent(
    ai,
    [
      `Write a short, clear Session Summary for this Rizz Voice session. Cover briefly what happened and give one crisp conclusion. Do not invent scores or details not in the transcript.`,
      `Transcript:\n${transcript}`,
    ].join('\n\n'),
    {
      systemInstruction: getCoachSystemInstruction(params.intensity, 'coaching'),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          topic: { type: Type.STRING, description: 'Short 2-5 word session topic.' },
          whatHappened: {
            type: Type.STRING,
            description: 'Short 1-2 sentence summary of what happened in the session.',
          },
          conclusion: {
            type: Type.STRING,
            description: 'Clear 1-sentence conclusion and main takeaway to carry forward.',
          },
          keep: { type: Type.STRING, description: 'One effective choice the user made.' },
          improve: { type: Type.STRING, description: 'One grounded improvement.' },
          nextAttempt: { type: Type.STRING, description: 'One concrete suggested next attempt.' },
        },
        required: ['topic', 'whatHappened', 'conclusion', 'keep', 'improve', 'nextAttempt'],
      },
    }
  );

  const parsed = parseModelJson<SessionRecap>(response.text);
  const keep =
    typeof parsed.keep === 'string' && parsed.keep.trim()
      ? parsed.keep.trim()
      : 'You stated what happened directly instead of dodging the topic.';
  const improve =
    typeof parsed.improve === 'string' && parsed.improve.trim()
      ? parsed.improve.trim()
      : 'Keep your opening shorter and pause after asking one clear question.';
  const nextAttempt =
    typeof parsed.nextAttempt === 'string' && parsed.nextAttempt.trim()
      ? parsed.nextAttempt.trim()
      : 'Try one calm, direct sentence in your next practice round.';

  return {
    topic: typeof parsed.topic === 'string' && parsed.topic.trim() ? parsed.topic.trim() : fallbackTopic,
    whatHappened:
      typeof parsed.whatHappened === 'string' && parsed.whatHappened.trim()
        ? parsed.whatHappened.trim()
        : `${keep} ${improve}`,
    conclusion:
      typeof parsed.conclusion === 'string' && parsed.conclusion.trim()
        ? parsed.conclusion.trim()
        : nextAttempt,
    keep,
    improve,
    nextAttempt,
    isShortSession: userTurns.length < 2,
  };
}

export async function transcribeAudioClip(base64Audio: string, mimeType: string): Promise<string> {
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: mimeType || 'audio/webm',
            data: base64Audio,
          },
        },
        { text: 'Transcribe this spoken user message accurately. Return only the spoken words.' },
      ],
    },
  });
  return (response.text ?? '').trim();
}

export async function synthesizeCoachSpeech(
  text: string,
  intensity: CoachIntensity
): Promise<{ base64Wav: string; mimeType: string } | null> {
  let ai: GoogleGenAI;
  try {
    ai = getGeminiLiveClient();
  } catch {
    return null;
  }
  const style =
    intensity === 'supportive'
      ? 'Warm, calm, mature, encouraging male conversation coach'
      : intensity === 'brutally_honest'
        ? 'Confident, sharp, witty, dry-humored male conversation coach'
        : 'Direct, composed, perceptive, natural male conversation coach';

  const extractAudio = (response: Awaited<ReturnType<typeof ai.models.generateContent>>) => {
    const parts = response.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (part?.inlineData?.data) {
        return {
          base64Wav: part.inlineData.data,
          mimeType: part.inlineData.mimeType || 'audio/wav',
        };
      }
    }
    return null;
  };

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text,
              speechMetadata: { style },
            },
          ],
        },
      ],
      config: {
        abortSignal: AbortSignal.timeout(4500),
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Fenrir' },
          },
        },
      },
    });
    const audio = extractAudio(response);
    if (audio) return audio;
  } catch (err) {
    console.warn('[TTS] gemini-3.8-flash-lite-tts failed:', err instanceof Error ? err.message : err);
  }

  // Fallback: synthesize with Gemini 3.8 Live (same Fenrir voice) into 24kHz PCM
  try {
    const pcmChunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      let done = false;
      let session: Awaited<ReturnType<typeof ai.live.connect>> | null = null;
      const finish = (err?: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        try {
          session?.close();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve();
      };

      const timeout = setTimeout(() => finish(), 5000);

      void ai.live
        .connect({
          model: LIVE_MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Fenrir' } },
            },
            systemInstruction: `Read the user's text aloud verbatim in a ${style} voice. Do not add any extra commentary or words.`,
          },
          callbacks: {
            onmessage: (message: LiveServerMessage) => {
              const sc = message.serverContent;
              for (const part of sc?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  pcmChunks.push(Buffer.from(part.inlineData.data, 'base64'));
                }
              }
              if (sc?.turnComplete) {
                finish();
              }
            },
            onerror: (err: unknown) => finish(err),
            onclose: () => finish(),
          },
        })
        .then((s) => {
          session = s;
          if (done) {
            try {
              s.close();
            } catch {
              // ignore
            }
            return;
          }
          s.sendClientContent({
            turns: [{ role: 'user', parts: [{ text }] }],
            turnComplete: true,
          });
        })
        .catch((err) => finish(err));
    });

    if (pcmChunks.length > 0) {
      return {
        base64Wav: Buffer.concat(pcmChunks).toString('base64'),
        mimeType: 'audio/pcm;rate=24000',
      };
    }
    return null;
  } catch (err) {
    console.warn('[TTS] gemini-3.8-live fallback failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
