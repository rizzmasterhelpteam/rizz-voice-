import type { Session, LiveServerMessage } from '@google/genai';
import type { CustomPracticeScenarioInput } from '../types';
import type {
  CoachIntensity,
  DailyUsageState,
  PracticeScenarioId,
  SessionLifecycleState,
} from '../types';
import { apiClient, ApiError } from './client';
import { smoothAudioLevel } from './policy';

export interface VoiceEngineCallbacks {
  onLifecycleChange: (state: SessionLifecycleState) => void;
  onMicCaptureChange: (capturing: boolean) => void;
  onAudioLevelChange: (mouthOpenness: number, bars: number[]) => void;
  onUserTranscript: (text: string) => void;
  onCoachTranscript: (text: string, isFinal: boolean) => void;
  onUsageUpdate?: (usage: DailyUsageState) => void;
  onError: (code: string, message: string) => void;
}

function createAudioContext(preferredSampleRate?: number): AudioContext {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    throw new Error('Web Audio is not supported in this browser.');
  }
  if (preferredSampleRate) {
    try {
      return new Ctor({ sampleRate: preferredSampleRate });
    } catch {
      // Some Android WebViews and desktop audio drivers reject custom hardware sample rates
    }
  }
  return new Ctor();
}

function downsampleTo16k(input: Float32Array, inputSampleRate: number): Float32Array {
  const targetRate = 16000;
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= targetRate || input.length === 0) {
    return input;
  }
  const ratio = inputSampleRate / targetRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(input.length - 1, low + 1);
    const frac = srcIndex - low;
    output[i] = input[low] * (1 - frac) + input[high] * frac;
  }
  return output;
}

function floatToInt16Base64(float32: Float32Array): string {
  const pcm16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64Pcm24kToFloat32(base64: string): Float32Array {
  try {
    const binary = atob(base64);
    const len = binary.length;
    if (len < 2) return new Float32Array(0);
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const view = new DataView(bytes.buffer);
    const samples = Math.floor(len / 2);
    const float32 = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }
    return float32;
  } catch {
    return new Float32Array(0);
  }
}

function computeMicWaveBars(samples: Float32Array): number[] {
  const bars: number[] = [];
  const step = Math.max(1, Math.floor(samples.length / 16));
  for (let i = 0; i < 16; i++) {
    let sumSq = 0;
    const start = i * step;
    const end = Math.min(samples.length, start + step);
    for (let j = start; j < end; j++) {
      sumSq += samples[j] * samples[j];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    const energy = Math.min(1, rms * 5.2);
    bars.push(Math.max(0.16, energy));
  }
  return bars;
}

/**
 * Manages scheduled Web Audio playback with true audible-playback detection
 * and amplitude-driven mouth openness (never animates speech before a queued chunk is audible,
 * and snaps mouth closed immediately on pause, mute, interruption, or teardown).
 */
export class CoachAudioPlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gainNode: GainNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private scheduledIntervals: Array<{ start: number; end: number }> = [];
  private nextStartTime = 0;
  private rafId: number | null = null;
  private lastTickMs = 0;
  private smoothedLevel = 0;
  private muted = false;
  private disposed = false;

  private readonly onAudioLevel: (mouthLevel: number, bars: number[]) => void;
  private readonly onAudibleStateChange: (audible: boolean) => void;
  private wasAudible = false;
  private lastAudibleAtMs = 0;

  constructor(
    onAudioLevel: (mouthLevel: number, bars: number[]) => void,
    onAudibleStateChange: (audible: boolean) => void
  ) {
    this.onAudioLevel = onAudioLevel;
    this.onAudibleStateChange = onAudibleStateChange;
  }

  public revive(): void {
    this.disposed = false;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = createAudioContext(24000);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.6;
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;
      this.analyser.connect(this.gainNode);
      this.gainNode.connect(this.ctx.destination);
      this.nextStartTime = this.ctx.currentTime;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.gainNode && this.ctx && this.ctx.state !== 'closed') {
      try {
        this.gainNode.gain.setValueAtTime(muted ? 0 : 1, this.ctx.currentTime);
      } catch {
        this.gainNode.gain.value = muted ? 0 : 1;
      }
    }
    if (muted) {
      this.smoothedLevel = 0;
      this.onAudioLevel(0, new Array(16).fill(0.15));
    }
  }

  public queuePcm24kChunk(base64Pcm: string): void {
    if (this.disposed || !base64Pcm) return;
    try {
      const ctx = this.ensureContext();
      const samples = base64Pcm24kToFloat32(base64Pcm);
      if (samples.length === 0 || !this.analyser) return;

      // Web Audio automatically resamples 24kHz AudioBuffer to the AudioContext's hardware rate
      const buffer = ctx.createBuffer(1, samples.length, 24000);
      buffer.getChannelData(0).set(samples);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.analyser);

      const startTime = Math.max(ctx.currentTime + 0.02, this.nextStartTime);
      const endTime = startTime + buffer.duration;
      this.nextStartTime = endTime;

      const interval = { start: startTime, end: endTime };
      this.scheduledIntervals.push(interval);
      this.activeSources.add(source);

      source.onended = () => {
        this.activeSources.delete(source);
        this.scheduledIntervals = this.scheduledIntervals.filter((it) => it !== interval);
      };

      source.start(startTime);
      this.startMeterLoop();
    } catch {
      // Never crash the app on an audio decode or scheduling hiccup
    }
  }

  public async playWavBase64(base64Wav: string): Promise<void> {
    if (this.disposed || !base64Wav) return;
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      const binary = atob(base64Wav);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }

      const isRiffWav =
        bytes.length >= 12 &&
        bytes[0] === 0x52 && // R
        bytes[1] === 0x49 && // I
        bytes[2] === 0x46 && // F
        bytes[3] === 0x46; // F

      let decoded: AudioBuffer | null = null;
      if (isRiffWav) {
        try {
          decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
        } catch {
          decoded = null;
        }
      }

      if (!decoded) {
        this.stopPlayback();
        this.queuePcm24kChunk(base64Wav);
        return;
      }

      if (this.disposed || !this.analyser) return;

      this.stopPlayback();
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(this.analyser);

      const startTime = ctx.currentTime + 0.02;
      const endTime = startTime + decoded.duration;
      this.nextStartTime = endTime;

      const interval = { start: startTime, end: endTime };
      this.scheduledIntervals.push(interval);
      this.activeSources.add(source);

      source.onended = () => {
        this.activeSources.delete(source);
        this.scheduledIntervals = this.scheduledIntervals.filter((it) => it !== interval);
      };

      source.start(startTime);
      this.startMeterLoop();
    } catch {
      this.stopPlayback();
    }
  }

  private startMeterLoop(): void {
    if (this.rafId !== null || this.disposed) return;
    this.lastTickMs = performance.now();

    const tick = (nowMs: number) => {
      if (this.disposed || !this.ctx || !this.analyser) {
        this.rafId = null;
        return;
      }

      const dtMs = nowMs - this.lastTickMs;
      this.lastTickMs = nowMs;
      const audioTime = this.ctx.currentTime;

      // Only count as audible when a scheduled chunk's start time has actually been reached
      const isCurrentlyAudible = this.scheduledIntervals.some(
        (it) => audioTime >= it.start - 0.01 && audioTime <= it.end + 0.02
      );
      if (isCurrentlyAudible) {
        this.lastAudibleAtMs = nowMs;
      }
      // Keep speaking state stable across brief network gaps (<180ms) between streamed audio chunks
      const withinHold = this.wasAudible && this.lastAudibleAtMs > 0 && nowMs - this.lastAudibleAtMs < 180;
      const effectiveAudible = isCurrentlyAudible || withinHold;

      if (effectiveAudible !== this.wasAudible) {
        this.wasAudible = effectiveAudible;
        this.onAudibleStateChange(effectiveAudible);
      }

      if (isCurrentlyAudible && !this.muted) {
        const timeData = new Uint8Array(this.analyser.fftSize);
        this.analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const v = (timeData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        this.smoothedLevel = smoothAudioLevel(this.smoothedLevel, rms, dtMs, true);

        const freqData = new Uint8Array(this.analyser.frequencyBinCount);
        this.analyser.getByteFrequencyData(freqData);
        const bars: number[] = [];
        const step = Math.max(1, Math.floor(freqData.length / 16));
        for (let i = 0; i < 16; i++) {
          const val = freqData[i * step] / 255;
          bars.push(Math.max(0.14, Math.min(1, val * 1.15)));
        }
        this.onAudioLevel(this.smoothedLevel, bars);
      } else if (withinHold && !this.muted) {
        this.smoothedLevel = smoothAudioLevel(this.smoothedLevel, 0, dtMs, false);
        const holdBar = Math.max(0.15, 0.15 + this.smoothedLevel * 0.45);
        this.onAudioLevel(this.smoothedLevel, new Array(16).fill(holdBar));
      } else {
        this.smoothedLevel = smoothAudioLevel(this.smoothedLevel, 0, dtMs, false);
        this.onAudioLevel(0, new Array(16).fill(0.15));
      }

      if (this.activeSources.size > 0 || this.scheduledIntervals.length > 0 || withinHold) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        if (this.wasAudible) {
          this.wasAudible = false;
          this.onAudibleStateChange(false);
        }
        this.lastAudibleAtMs = 0;
        this.smoothedLevel = 0;
        this.onAudioLevel(0, new Array(16).fill(0.15));
        this.rafId = null;
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public stopPlayback(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources.clear();
    this.scheduledIntervals = [];
    this.lastAudibleAtMs = 0;
    if (this.ctx && this.ctx.state !== 'closed') {
      this.nextStartTime = this.ctx.currentTime;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.wasAudible) {
      this.wasAudible = false;
      this.onAudibleStateChange(false);
    }
    this.smoothedLevel = 0;
    this.onAudioLevel(0, new Array(16).fill(0.15));
  }

  public dispose(): void {
    this.disposed = true;
    this.stopPlayback();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.analyser = null;
    this.gainNode = null;
  }
}

/**
 * Reliable turn-based microphone recorder used by fictional practice roleplay
 * and fallback voice clips. Releases all audio tracks cleanly.
 */
export class TurnAudioRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private meterCtx: AudioContext | null = null;
  private meterRaf: number | null = null;
  private capturing = false;
  private startedAt = 0;

  public isCapturing(): boolean {
    return this.capturing;
  }

  public async start(onMicLevel?: (bars: number[]) => void): Promise<void> {
    if (this.capturing) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is unavailable in this browser.');
    }
    this.chunks = [];

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.stream = stream;

    const mimeType =
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';

    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    this.recorder = recorder;
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
    };

    if (onMicLevel) {
      try {
        this.meterCtx = createAudioContext();
        const src = this.meterCtx.createMediaStreamSource(stream);
        const analyser = this.meterCtx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);

        const loop = () => {
          if (!this.capturing) return;
          const data = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteFrequencyData(data);
          const bars: number[] = [];
          const step = Math.max(1, Math.floor(data.length / 16));
          for (let i = 0; i < 16; i++) {
            bars.push(Math.max(0.16, Math.min(1, (data[i * step] / 255) * 1.4)));
          }
          onMicLevel(bars);
          this.meterRaf = requestAnimationFrame(loop);
        };
        this.meterRaf = requestAnimationFrame(loop);
      } catch {
        // Continue recording even if meter Web Audio context fails
      }
    }

    this.capturing = true;
    this.startedAt = Date.now();
    recorder.start(200);
  }

  public async stopAndGetClip(): Promise<{ base64: string; mimeType: string; durationMs: number } | null> {
    if (!this.capturing || !this.recorder) return null;
    const durationMs = Date.now() - this.startedAt;
    const rec = this.recorder;

    const blob = await new Promise<Blob>((resolve) => {
      rec.onstop = () => {
        resolve(new Blob(this.chunks, { type: rec.mimeType || 'audio/webm' }));
      };
      try {
        rec.stop();
      } catch {
        resolve(new Blob(this.chunks, { type: rec.mimeType || 'audio/webm' }));
      }
    });

    this.cleanupResources();

    if (durationMs < 350 || blob.size < 400) {
      return null;
    }

    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = res.indexOf(',');
        resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
      };
      reader.onerror = () => reject(new Error('Failed to encode audio recording.'));
      reader.readAsDataURL(blob);
    });

    return {
      base64,
      mimeType: blob.type || 'audio/webm',
      durationMs,
    };
  }

  public discard(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.cleanupResources();
  }

  private cleanupResources(): void {
    this.capturing = false;
    if (this.meterRaf !== null) {
      cancelAnimationFrame(this.meterRaf);
      this.meterRaf = null;
    }
    if (this.meterCtx && this.meterCtx.state !== 'closed') {
      void this.meterCtx.close().catch(() => {});
    }
    this.meterCtx = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
    }
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
  }
}

/**
 * Gemini 3.8 Live WebSocket controller with server-minted ephemeral token authentication,
 * crash-safe 16kHz PCM mic streaming (with hardware sample-rate resampling),
 * and 24kHz PCM scheduled playback.
 */
export class GeminiLiveClient {
  private session: Session | null = null;
  private generation = 0;
  private expiryTimer?: number;
  private micStream: MediaStream | null = null;
  private inputCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private player: CoachAudioPlayer;
  private callbacks: VoiceEngineCallbacks;
  private micCapturing = false;
  private isAudible = false;
  private outputBuffer = '';
  private inputBuffer = '';

  constructor(callbacks: VoiceEngineCallbacks) {
    this.callbacks = callbacks;
    this.player = new CoachAudioPlayer(
      (level, bars) => this.callbacks.onAudioLevelChange(level, bars),
      (audible) => {
        this.isAudible = audible;
        if (audible) {
          this.callbacks.onLifecycleChange('speaking');
        } else if (this.micCapturing) {
          this.callbacks.onLifecycleChange('listening');
        } else if (this.session) {
          this.callbacks.onLifecycleChange('idle');
        }
      }
    );
  }

  public isConnected(): boolean {
    return Boolean(this.session);
  }

  public isMicCapturing(): boolean {
    return this.micCapturing;
  }

  public setMuted(muted: boolean): void {
    this.player.setMuted(muted);
  }

  public stopCoachPlayback(): void {
    this.player.stopPlayback();
  }

  public sendText(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed || !this.session) return false;
    try {
      this.player.stopPlayback();
      this.session.sendRealtimeInput({ text: trimmed });
      this.callbacks.onLifecycleChange('processing');
      return true;
    } catch {
      return false;
    }
  }

  public async connect(params: {
    intensity: CoachIntensity;
    mode: 'coaching' | 'practice';
    scenarioId?: PracticeScenarioId;
    customScenario?: CustomPracticeScenarioInput;
  }): Promise<boolean> {
    this.disconnect();
    const generation = ++this.generation;
    this.player.revive();
    this.callbacks.onLifecycleChange('connecting');

    let timeout: number | undefined;
    let discardConnection = false;
    try {
      const credential = await apiClient.mintLiveToken(params);
      if (generation !== this.generation) return false;
      this.callbacks.onUsageUpdate?.(credential.usage);
      const { GoogleGenAI, Modality } = await import('@google/genai');
      if (generation !== this.generation) return false;
      const client = new GoogleGenAI({
        apiKey: credential.token,
        httpOptions: { apiVersion: 'v1beta' },
      });
      const connection = client.live.connect({
        model: credential.model,
        config: { responseModalities: [Modality.AUDIO] },
        callbacks: {
          onmessage: (message) => {
            if (generation === this.generation) this.receive(message);
          },
          onclose: () => {
            if (generation === this.generation && this.session) {
              this.disconnect();
              this.callbacks.onError('PROVIDER_UNAVAILABLE', 'Live voice disconnected. Tap to reconnect or switch to keyboard.');
            }
          },
          onerror: () => {
            if (generation === this.generation && this.session) {
              this.disconnect();
              this.callbacks.onError('PROVIDER_UNAVAILABLE', 'Live voice was interrupted. Tap to reconnect.');
            }
          },
        },
      }).then((session) => {
        if (discardConnection || generation !== this.generation) session.close();
        return session;
      });
      const session = await Promise.race([connection, new Promise<never>((_resolve, reject) => {
        timeout = window.setTimeout(() => reject(new Error('Live voice connection timed out.')), 12_000);
      })]);
      if (generation !== this.generation) return false;
      this.session = session;
      this.expiryTimer = window.setTimeout(() => {
        if (generation !== this.generation) return;
        this.disconnect();
        this.callbacks.onError('SESSION_EXPIRED', 'This live voice session ended. Tap to start another.');
      }, Math.max(0, Date.parse(credential.expiresAt) - Date.now()));
      this.callbacks.onLifecycleChange('idle');
      return true;
    } catch (error) {
      discardConnection = true;
      if (generation !== this.generation) return false;
      this.disconnect();
      if (error instanceof ApiError) {
        this.callbacks.onError(error.code, error.message);
      } else {
        this.callbacks.onError('PROVIDER_UNAVAILABLE', 'Unable to connect to live voice. Try again or switch to keyboard.');
      }
      return false;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  private receive(message: LiveServerMessage): void {
    const content = message.serverContent;
    if (!content) return;
    if (content.interrupted) {
      this.player.stopPlayback();
      this.outputBuffer = '';
    }
    this.inputBuffer += content.inputTranscription?.text ?? '';
    if (content.outputTranscription?.text && !content.interrupted) {
      this.flushUserTranscript();
      this.outputBuffer += content.outputTranscription.text;
      this.callbacks.onCoachTranscript(this.outputBuffer, false);
    }
    for (const part of content.interrupted ? [] : content.modelTurn?.parts ?? []) {
      if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
        this.player.queuePcm24kChunk(part.inlineData.data);
      }
    }
    if (content.turnComplete) {
      this.flushUserTranscript();
      if (this.outputBuffer.trim()) this.callbacks.onCoachTranscript(this.outputBuffer.trim(), true);
      this.outputBuffer = '';
      if (!this.isAudible) this.callbacks.onLifecycleChange(this.micCapturing ? 'listening' : 'idle');
    }
  }

  private flushUserTranscript(): void {
    const text = this.inputBuffer.trim();
    if (text) this.callbacks.onUserTranscript(text);
    this.inputBuffer = '';
  }

  public async startMicCapture(): Promise<boolean> {
    if (!this.session) return false;
    if (this.micCapturing) return true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError(
        'MIC_DENIED',
        'Microphone access is unavailable in this browser. Switch to keyboard anytime.'
      );
      return false;
    }

    const generation = this.generation;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (generation !== this.generation || !this.session) {
        for (const track of stream.getTracks()) track.stop();
        return false;
      }
      this.micStream = stream;
      this.inputCtx = createAudioContext(16000);
      if (this.inputCtx.state === 'suspended') {
        await this.inputCtx.resume().catch(() => {});
      }

      if (generation !== this.generation || !this.inputCtx) return false;
      const src = this.inputCtx.createMediaStreamSource(stream);
      const processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
      // Route through zero-gain node to destination so Chrome/Android keeps onaudioprocess firing without echo
      const silentGain = this.inputCtx.createGain();
      silentGain.gain.value = 0;

      this.processor = processor;
      this.silentGain = silentGain;

      const actualSampleRate = this.inputCtx.sampleRate || 16000;

      processor.onaudioprocess = (ev) => {
        if (!this.micCapturing || !this.session) return;
        try {
          const rawChannel = ev.inputBuffer.getChannelData(0);
          const pcm16k = downsampleTo16k(rawChannel, actualSampleRate);
          const base64 = floatToInt16Base64(pcm16k);
          this.session.sendRealtimeInput({ audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } });
          if (!this.isAudible) {
            this.callbacks.onAudioLevelChange(0, computeMicWaveBars(rawChannel));
          }
        } catch {
          // Ignore transient encoding or socket-closing frames
        }
      };

      src.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(this.inputCtx.destination);

      this.micCapturing = true;
      this.callbacks.onMicCaptureChange(true);
      this.callbacks.onLifecycleChange('listening');
      return true;
    } catch {
      this.stopMicCapture(false);
      this.callbacks.onError(
        'MIC_DENIED',
        'Enable microphone permission in device settings, or continue by typing.'
      );
      return false;
    }
  }

  public stopMicCapture(commitTurn = true): void {
    const wasCapturing = this.micCapturing;
    this.micCapturing = false;
    this.callbacks.onMicCaptureChange(false);

    if (wasCapturing && commitTurn && this.session) {
      try {
        this.session.sendRealtimeInput({ audioStreamEnd: true });
        if (!this.isAudible) {
          this.callbacks.onLifecycleChange('processing');
        }
      } catch {
        // Socket may already be closing
      }
    }

    if (this.processor) {
      try {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // ignore
      }
      this.silentGain = null;
    }
    if (this.inputCtx && this.inputCtx.state !== 'closed') {
      void this.inputCtx.close().catch(() => {});
    }
    this.inputCtx = null;
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
    }
    this.micStream = null;
    if (!this.isAudible) {
      this.callbacks.onAudioLevelChange(0, new Array(16).fill(0.18));
    }
  }

  public disconnect(): void {
    this.generation++;
    window.clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    const session = this.session;
    this.session = null;
    this.stopMicCapture(false);
    this.player.dispose();
    this.outputBuffer = '';
    this.inputBuffer = '';
    session?.close();
  }
}
