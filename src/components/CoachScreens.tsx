import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Flag,
  History,
  Keyboard,
  MessageSquare,
  Mic,
  PhoneOff,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import type {
  CoachExpression,
  ConversationTurn,
  DailyUsageState,
  SavedSession,
  SessionLifecycleState,
  SessionRecap,
  UserProfile,
} from '../types';
import {
  formatSessionTimer,
  INTENSITY_META,
  MAX_TALK_SESSION_SECONDS,
} from '../lib/policy';
import {
  COACH_ACTIONS,
  getNextInteractiveAction,
  selectCoachActionForTurn,
  type CoachActionId,
} from '../lib/coachActions';
import { apiClient, ApiError } from '../lib/client';
import { clearCoachDraft, loadCoachDraft, saveCoachDraft } from '../lib/cache';
import { CoachAudioPlayer, GeminiLiveClient, TurnAudioRecorder } from '../lib/live';
import { BrandMark, WaveformBars } from './BrandMark';
import { CoachAvatar } from './CoachAvatar';

export type CoachViewMode = 'home' | 'mic_consent' | 'session' | 'recap';

interface CoachScreensProps {
  user: UserProfile;
  recentSessions: SavedSession[];
  viewMode: CoachViewMode;
  onViewModeChange: (mode: CoachViewMode) => void;
  onStartPractice: () => void;
  onOpenSessionDetail: (session: SavedSession) => void;
  onUserUpdated: (user: UserProfile) => void;
  onUsageUpdated: (usage: DailyUsageState) => void;
  onSessionSaved: (session: SavedSession) => void;
  onRequireSubscription: () => void;
  onReportResponse: (excerpt: string) => void;
}

export const CoachScreens: React.FC<CoachScreensProps> = ({
  user,
  recentSessions = [],
  viewMode,
  onViewModeChange,
  onStartPractice,
  onOpenSessionDetail,
  onUserUpdated,
  onUsageUpdated,
  onSessionSaved,
  onRequireSubscription,
  onReportResponse,
}) => {
  const [lifecycle, setLifecycle] = useState<SessionLifecycleState>('idle');
  const [emotion, setEmotion] = useState<CoachExpression>('idle');
  const [isMicCapturing, setIsMicCapturing] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [waveBars, setWaveBars] = useState<number[]>(new Array(16).fill(0.18));
  const cachedDraft = React.useMemo(() => loadCoachDraft(user.id), [user.id]);
  const [inputMode, setInputMode] = useState<'voice' | 'keyboard'>(
    cachedDraft?.inputMode ?? 'voice'
  );
  const [speakerMuted, setSpeakerMuted] = useState(!user.preferences.spokenReplies);
  const [captionsEnabled, setCaptionsEnabled] = useState(user.preferences.captions);
  const [showTranscriptDrawer, setShowTranscriptDrawer] = useState(false);

  const [turns, setTurns] = useState<ConversationTurn[]>(
    user.preferences.saveTranscripts && cachedDraft?.turns ? cachedDraft.turns : []
  );
  const [draftText, setDraftText] = useState(cachedDraft?.draftText ?? '');
  const [currentCaption, setCurrentCaption] = useState<string>(
    (user.preferences.saveTranscripts && cachedDraft?.currentCaption) ||
      "Tell me what happened, or practice the exact line you want to say. I'll give you honest, usable feedback."
  );
  const [liveModeActive, setLiveModeActive] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(MAX_TALK_SESSION_SECONDS);
  const [timedOut, setTimedOut] = useState(false);
  const [errorState, setErrorState] = useState<{
    kind: 'offline' | 'mic_denied' | 'service_error';
    message: string;
  } | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [recap, setRecap] = useState<SessionRecap | null>(null);
  const [recapLoading, setRecapLoading] = useState(false);
  const [savingSession, setSavingSession] = useState(false);
  const [activeAction, setActiveAction] = useState<CoachActionId | null>(null);
  const [actionNonce, setActionNonce] = useState(0);

  const recorderRef = useRef<TurnAudioRecorder | null>(null);
  const playerRef = useRef<CoachAudioPlayer | null>(null);
  const liveClientRef = useRef<GeminiLiveClient | null>(null);
  const actionTimerRef = useRef<number | null>(null);
  const pendingPostSpeechActionRef = useRef<CoachActionId | null>(null);
  const tapActionStepRef = useRef(0);
  const sessionEndedRef = useRef(false);
  const turnsRef = useRef<ConversationTurn[]>(turns);
  turnsRef.current = turns;

  const clearCoachActionTimer = () => {
    if (actionTimerRef.current !== null) {
      window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = null;
    }
  };

  const triggerCoachAction = (action: CoachActionId, durationOverrideMs?: number) => {
    clearCoachActionTimer();
    setActiveAction(action);
    setActionNonce((n) => n + 1);
    const holdMs = durationOverrideMs ?? COACH_ACTIONS[action].durationMs;
    actionTimerRef.current = window.setTimeout(() => {
      setActiveAction(null);
      actionTimerRef.current = null;
    }, holdMs);
  };

  const handleTapCoach = () => {
    const next = getNextInteractiveAction(tapActionStepRef.current);
    tapActionStepRef.current += 1;
    triggerCoachAction(next, 1600);
  };

  // Cleanup all audio, mic, and Live WebSocket resources on unmount or backgrounding
  const teardownAudioAndSockets = () => {
    clearCoachActionTimer();
    pendingPostSpeechActionRef.current = null;
    setActiveAction(null);
    recorderRef.current?.discard();
    recorderRef.current = null;
    playerRef.current?.dispose();
    playerRef.current = null;
    liveClientRef.current?.disconnect();
    liveClientRef.current = null;
    setIsMicCapturing(false);
    setLiveModeActive(false);
    setAudioLevel(0);
    setWaveBars(new Array(16).fill(0.18));
  };

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        recorderRef.current?.discard();
        playerRef.current?.stopPlayback();
        liveClientRef.current?.stopMicCapture(false);
        setIsMicCapturing(false);
        setAudioLevel(0);
        setLifecycle((prev) => (prev === 'listening' || prev === 'speaking' ? 'idle' : prev));
      }
    };
    const onOffline = () => {
      recorderRef.current?.discard();
      setIsMicCapturing(false);
      setLifecycle('reconnecting');
      setErrorState({
        kind: 'offline',
        message: 'Reconnect to continue your conversation.',
      });
    };
    const onOnline = () => {
      setErrorState((prev) => (prev?.kind === 'offline' ? null : prev));
      setLifecycle((prev) => (prev === 'reconnecting' ? 'idle' : prev));
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      teardownAudioAndSockets();
    };
  }, []);

  useEffect(() => {
    playerRef.current?.setMuted(speakerMuted);
    liveClientRef.current?.setMuted(speakerMuted);
  }, [speakerMuted]);

  // Cache active session conversation & draft locally so reloads do not lose in-progress context
  useEffect(() => {
    if (viewMode !== 'session') return;
    saveCoachDraft(
      user.id,
      { turns, draftText, currentCaption, inputMode },
      user.preferences.saveTranscripts
    );
  }, [user.id, user.preferences.saveTranscripts, viewMode, turns, draftText, currentCaption, inputMode]);

  // Enforce 5-minute max per talk session with clean automatic transition to Session Summary
  useEffect(() => {
    if (viewMode !== 'session') return;
    sessionEndedRef.current = false;
    setSecondsLeft(MAX_TALK_SESSION_SECONDS);
    setTimedOut(false);

    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          if (!sessionEndedRef.current) {
            void handleEndSession(true);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [viewMode]);

  const ensurePlayer = (): CoachAudioPlayer => {
    if (!playerRef.current) {
      playerRef.current = new CoachAudioPlayer(
        (level, bars) => {
          setAudioLevel(level);
          setWaveBars(bars);
        },
        (audible) => {
          setLifecycle((prev) => {
            if (audible) {
              clearCoachActionTimer();
              setActiveAction(null);
              return 'speaking';
            }
            if (prev === 'speaking') {
              const queued = pendingPostSpeechActionRef.current;
              pendingPostSpeechActionRef.current = null;
              if (queued) {
                triggerCoachAction(queued);
              }
              return 'idle';
            }
            return prev;
          });
        }
      );
      playerRef.current.setMuted(speakerMuted);
    }
    return playerRef.current;
  };

  const handleOpenTalk = () => {
    if (!user.subscription.entitled) {
      onRequireSubscription();
      return;
    }
    clearCoachDraft(user.id);
    setTurns([]);
    setDraftText('');
    setErrorState(null);
    setRecap(null);
    setTimedOut(false);
    setSecondsLeft(MAX_TALK_SESSION_SECONDS);
    setEmotion('idle');
    setLifecycle('idle');
    const firstName = (user?.name || '').trim().split(/\s+/)[0] || '';
    setCurrentCaption(
      firstName
        ? `Ready when you are, ${firstName}. Tap the mic to talk live, or switch to keyboard anytime.`
        : "Tell me what happened, or practice the exact line you want to say. I'll give you honest, usable feedback."
    );
    if (!user.preferences.microphoneConsentGranted) {
      onViewModeChange('mic_consent');
    } else {
      setInputMode('voice');
      onViewModeChange('session');
    }
  };

  const handleGrantMicConsent = async () => {
    try {
      const updated = await apiClient.updateProfile({
        preferences: { microphoneConsentGranted: true },
      });
      onUserUpdated(updated.user);
    } catch {
      // Proceed even if preference sync fails temporarily
    }
    setInputMode('voice');
    onViewModeChange('session');
  };

  const handleUseKeyboardFromConsent = () => {
    setInputMode('keyboard');
    onViewModeChange('session');
  };

  const handleConnectLiveSession = async (): Promise<boolean> => {
    if (!user.subscription.entitled) {
      onRequireSubscription();
      return false;
    }
    setErrorState(null);
    playerRef.current?.stopPlayback();
    liveClientRef.current?.disconnect();

    const client = new GeminiLiveClient({
      onLifecycleChange: (st) => {
        setLifecycle((prev) => {
          if (st === 'speaking') {
            clearCoachActionTimer();
            setActiveAction(null);
          } else if (prev === 'speaking' && st === 'idle') {
            const queued = pendingPostSpeechActionRef.current;
            pendingPostSpeechActionRef.current = null;
            if (queued) {
              triggerCoachAction(queued);
            }
          }
          return st;
        });
      },
      onMicCaptureChange: (cap) => setIsMicCapturing(cap),
      onAudioLevelChange: (lvl, bars) => {
        setAudioLevel(lvl);
        setWaveBars(bars);
      },
      onUserTranscript: (text) => {
        if (!text.trim()) return;
        setTurns((prev) => [
          ...prev,
          { id: `u_${Date.now()}`, role: 'user', text: text.trim(), timestamp: new Date().toISOString() },
        ]);
      },
      onCoachTranscript: (text, isFinal) => {
        setCurrentCaption(text);
        if (isFinal) {
          setEmotion('straight_talk');
          pendingPostSpeechActionRef.current = selectCoachActionForTurn({
            expression: 'straight_talk',
            reply: text,
            turnIndex: turnsRef.current.length,
          });
          setTurns((prev) => [
            ...prev,
            {
              id: `c_${Date.now()}`,
              role: 'coach',
              text,
              expression: 'straight_talk',
              timestamp: new Date().toISOString(),
            },
          ]);
        }
      },
      onUsageUpdate: (u) => onUsageUpdated(u),
      onError: (code, message) => {
        setLiveModeActive(false);
        if (code === 'SUBSCRIPTION_REQUIRED') {
          teardownAudioAndSockets();
          onRequireSubscription();
        } else if (code === 'MIC_DENIED') {
          setErrorState({ kind: 'mic_denied', message });
        } else {
          setErrorState({ kind: 'service_error', message });
        }
        setLifecycle('error');
      },
    });
    liveClientRef.current = client;
    client.setMuted(speakerMuted);
    const connected = await client.connect({
      intensity: user.intensity,
      mode: 'coaching',
    });
    if (connected) {
      setLiveModeActive(true);
      const micOk = await client.startMicCapture();
      if (micOk) {
        setEmotion('listening');
      }
      return micOk;
    }
    return false;
  };

  const handleStartRecording = async () => {
    if (!user.subscription.entitled) {
      onRequireSubscription();
      return;
    }
    setErrorState(null);
    playerRef.current?.stopPlayback();

    // Primary voice engine: Gemini 3.8 Live real-time bidirectional audio
    if (liveClientRef.current?.isConnected()) {
      const started = await liveClientRef.current.startMicCapture();
      if (started) setEmotion('listening');
      return;
    }

    await handleConnectLiveSession();
  };

  const handleStopAndSendVoice = async () => {
    if (liveClientRef.current?.isConnected()) {
      liveClientRef.current.stopMicCapture(true);
      setEmotion('thinking');
      return;
    }

    const rec = recorderRef.current;
    if (!rec) return;
    setIsMicCapturing(false);
    setWaveBars(new Array(16).fill(0.18));

    const clip = await rec.stopAndGetClip();
    recorderRef.current = null;

    if (!clip) {
      setLifecycle('idle');
      setErrorState({
        kind: 'service_error',
        message: 'That recording was too short or silent. Tap talk and hold for a moment, or switch to keyboard.',
      });
      return;
    }

    await sendCoachTurnToServer({ audioBase64: clip.base64, audioMimeType: clip.mimeType });
  };

  const handleDiscardRecording = () => {
    if (liveClientRef.current?.isConnected()) {
      liveClientRef.current.stopMicCapture(false);
    } else {
      recorderRef.current?.discard();
      recorderRef.current = null;
    }
    setIsMicCapturing(false);
    setWaveBars(new Array(16).fill(0.18));
    setLifecycle('idle');
    setEmotion('idle');
  };

  const sendCoachTurnToServer = async (payload: {
    message?: string;
    audioBase64?: string;
    audioMimeType?: string;
  }) => {
    if (!user.subscription.entitled) {
      onRequireSubscription();
      return;
    }
    setErrorState(null);
    setLifecycle('processing');
    setEmotion('thinking');

    const optimisticUserText = payload.message?.trim() || '';
    const pendingId = `u_pending_${Date.now()}`;
    if (optimisticUserText) {
      setLastFailedPrompt(optimisticUserText);
      setTurns((prev) => [
        ...prev,
        {
          id: pendingId,
          role: 'user',
          text: optimisticUserText,
          timestamp: new Date().toISOString(),
        },
      ]);
    }

    try {
      const res = await apiClient.sendCoachTurn({
        message: optimisticUserText || undefined,
        audioBase64: payload.audioBase64,
        audioMimeType: payload.audioMimeType,
        history: turnsRef.current.filter((t) => t.id !== pendingId),
        intensity: user.intensity,
        spokenReplies: !speakerMuted,
      });

      const userTurn: ConversationTurn = {
        id: `u_${Date.now()}`,
        role: 'user',
        text: res.userTranscript || optimisticUserText,
        timestamp: new Date().toISOString(),
      };
      const coachTurn: ConversationTurn = {
        id: `c_${Date.now() + 1}`,
        role: 'coach',
        text: res.reply,
        expression: res.expression,
        observation: res.observation,
        improvement: res.improvement,
        exampleLine: res.exampleLine,
        timestamp: new Date().toISOString(),
      };

      setTurns((prev) => [...prev.filter((t) => t.id !== pendingId), userTurn, coachTurn]);
      setCurrentCaption(res.reply);
      setEmotion(res.expression);
      setLastFailedPrompt(null);
      onUsageUpdated(res.usage);

      const chosenAction = selectCoachActionForTurn({
        expression: res.expression,
        reply: res.reply,
        exampleLine: res.exampleLine,
        turnIndex: turnsRef.current.length,
      });

      if (res.audio && !speakerMuted) {
        pendingPostSpeechActionRef.current = chosenAction;
        const player = ensurePlayer();
        try {
          await player.playWavBase64(res.audio.base64Wav);
        } catch {
          // Graceful fallback if browser autoplay blocks audio
          pendingPostSpeechActionRef.current = null;
          setLifecycle('idle');
          triggerCoachAction(chosenAction);
        }
      } else {
        setLifecycle('idle');
        triggerCoachAction(chosenAction);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'SUBSCRIPTION_REQUIRED' || err.status === 402) {
          teardownAudioAndSockets();
          onRequireSubscription();
          return;
        }
        if (err.code === 'NETWORK_OFFLINE') {
          setErrorState({ kind: 'offline', message: err.message });
          setLifecycle('reconnecting');
          return;
        }
        setErrorState({ kind: 'service_error', message: err.message });
      } else {
        setErrorState({
          kind: 'service_error',
          message: "Couldn't get a reply right now. Your last message is still here.",
        });
      }
      setLifecycle('error');
    }
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draftText.trim();
    if (!text || lifecycle === 'processing') return;
    setDraftText('');
    await sendCoachTurnToServer({ message: text });
  };

  const handleStopCoachSpeech = () => {
    pendingPostSpeechActionRef.current = null;
    playerRef.current?.stopPlayback();
    liveClientRef.current?.stopCoachPlayback();
    setAudioLevel(0);
    setLifecycle('idle');
    triggerCoachAction('hold_up', 1250);
  };

  const handleEndSession = async (autoEnded = false) => {
    sessionEndedRef.current = true;
    teardownAudioAndSockets();
    setTimedOut(autoEnded);
    setLifecycle('ended');
    setEmotion('completed');
    onViewModeChange('recap');
    setRecapLoading(true);
    try {
      const res = await apiClient.generateRecap({
        turns: turnsRef.current,
        mode: 'coaching',
      });
      setRecap(res.recap);
    } catch {
      const userCount = turnsRef.current.filter((t) => t.role === 'user').length;
      setRecap({
        topic: 'Conversation coaching',
        whatHappened:
          userCount > 0
            ? 'You talked through what happened and worked through a clearer, calmer way to respond.'
            : 'You opened a coaching session and checked in with your coach.',
        conclusion:
          userCount > 0
            ? 'Keep your next move short, direct, and low-pressure.'
            : 'Share one real moment next time so your coach can give tailored advice.',
        keep:
          userCount > 0
            ? 'You stated what was on your mind directly.'
            : 'You opened a session and checked in.',
        improve:
          userCount > 0
            ? 'Trim extra filler and leave room for the other person to respond.'
            : 'Share at least one message or voice clip so I can give specific feedback.',
        nextAttempt: 'Try one honest, low-pressure sentence next round.',
        isShortSession: userCount < 2,
      });
    } finally {
      setRecapLoading(false);
    }
  };

  const handleSaveRecapSession = async () => {
    if (!recap || savingSession) return;
    setSavingSession(true);
    try {
      const res = await apiClient.saveSession({
        title: recap.topic,
        summary: recap.whatHappened || recap.conclusion || recap.improve,
        mode: 'coaching',
        turns: turnsRef.current,
        recap,
      });
      onSessionSaved(res.session);
      clearCoachDraft(user.id);
      setTurns([]);
      setDraftText('');
      onViewModeChange('home');
    } finally {
      setSavingSession(false);
    }
  };

  // --- 1. HOME SCREEN (SUBSCRIBED — FOCUSED VOICE COACH) ---
  if (viewMode === 'home') {
    const firstName = (user?.name || '').trim().split(/\s+/)[0] || 'there';

    return (
      <div className="px-5 pt-3 pb-24 lg:py-8 lg:min-h-screen lg:flex lg:flex-col lg:justify-center max-w-5xl mx-auto w-full">
        {/* Quiet top session cap notice */}
        <p className="text-xs text-[#8E8E98] text-center lg:text-left mb-4 tabular-nums">
          5 min max per talk · Unlimited sessions
        </p>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center w-full">
          {/* Coach Visual Anchor */}
          <div className="lg:col-span-5 flex flex-col items-center">
            <CoachAvatar
              variant="hero"
              expression="idle"
              action={activeAction}
              actionNonce={actionNonce}
              onTapCoach={handleTapCoach}
              reducedMotion={user.preferences.reducedMotion}
              showBurgundyGlow
              className="h-[235px] sm:h-[275px] lg:h-[350px]"
            />
          </div>

          {/* Primary Voice Coach Actions */}
          <div className="lg:col-span-7 space-y-6">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#F5F5F5]">
                Hey, {firstName}.
              </h1>
              <p className="mt-1.5 text-base text-[#A1A1AA]">
                What happened? Let&apos;s talk.
              </p>
            </div>

            <div className="space-y-3">
              <button
                type="button"
                onClick={handleOpenTalk}
                className="w-full min-h-[54px] rounded-2xl bg-[#E53935] hover:bg-[#F04540] active:scale-[0.99] text-white font-semibold text-base inline-flex items-center justify-center gap-2.5 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E53935]"
              >
                <Mic className="w-5 h-5" />
                <span>Talk to Coach</span>
              </button>

              <button
                type="button"
                onClick={onStartPractice}
                className="w-full min-h-[52px] rounded-2xl bg-transparent border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium text-base inline-flex items-center justify-center gap-2.5 transition-colors"
              >
                <MessageSquare className="w-5 h-5" />
                <span>Practice a conversation</span>
              </button>
            </div>

            <div className="flex items-center justify-center lg:justify-start text-xs text-[#A1A1AA] px-1">
              <span>
                Coaching style:{' '}
                <strong className="text-[#F5F5F5] font-medium">
                  {(INTENSITY_META[user.intensity] ?? INTENSITY_META.straight_talk).label}
                </strong>
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- 2. MICROPHONE CONSENT SCREEN ---
  if (viewMode === 'mic_consent') {
    return (
      <div className="min-h-[calc(100vh-64px)] px-5 py-4 max-w-md mx-auto flex flex-col justify-center space-y-6">
        <div className="flex items-center justify-between">
          <button
            type="button"
            aria-label="Back home"
            onClick={() => onViewModeChange('home')}
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <BrandMark size="sm" />
          <span className="w-[44px]" aria-hidden="true" />
        </div>

        <div>
          <h1 className="text-3xl font-bold tracking-tight leading-tight">
            Your mic.
            <br />
            Your choice.
          </h1>
        </div>

        <div className="rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] p-5 flex items-center justify-center gap-4">
          <CoachAvatar
            variant="portrait"
            expression="idle"
            reducedMotion={user.preferences.reducedMotion}
            className="h-[160px] max-w-[175px] mx-0"
          />
          <div className="w-16 h-16 rounded-2xl border border-[#3B3B45] bg-[#24242B] inline-flex items-center justify-center shrink-0">
            <Mic className="w-7 h-7 text-[#F5F5F5]" />
          </div>
        </div>

        <div className="space-y-2.5 text-sm text-[#D4D4D8] leading-relaxed">
          <p>
            Allow microphone access to talk to your AI coach. You can switch to typing anytime.
          </p>
          <p className="text-xs text-[#A1A1AA]">
            Voice audio is processed to generate replies and is not kept longer than needed. Save transcripts only if you choose.
          </p>
        </div>

        <div className="space-y-3 pt-2">
          <button
            type="button"
            onClick={() => void handleGrantMicConsent()}
            className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
          >
            Continue to microphone
          </button>
          <button
            type="button"
            onClick={handleUseKeyboardFromConsent}
            className="w-full min-h-[50px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium inline-flex items-center justify-center gap-2"
          >
            <Keyboard className="w-4 h-4" />
            Use keyboard
          </button>
        </div>
      </div>
    );
  }

  // --- 3. SESSION SUMMARY SCREEN ---
  if (viewMode === 'recap') {
    return (
      <div className="px-5 py-6 pb-24 max-w-lg mx-auto w-full space-y-5">
        <div className="grid grid-cols-5 items-center gap-3">
          <div className="col-span-3">
            <h1 className="text-3xl font-bold tracking-tight leading-tight">Session summary.</h1>
            <p className="mt-1.5 text-sm text-[#A1A1AA]">
              {timedOut
                ? '5-minute talk complete. Here is what happened and your conclusion.'
                : 'A short summary of what happened and your conclusion.'}
            </p>
          </div>
          <div className="col-span-2">
            <CoachAvatar
              variant="portrait"
              expression="completed"
              action="celebrate"
              reducedMotion={user.preferences.reducedMotion}
              className="h-[145px]"
            />
          </div>
        </div>

        {recapLoading || !recap ? (
          <div className="p-6 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] text-sm text-[#A1A1AA] text-center">
            Putting together your short session summary...
          </div>
        ) : (
          <div className="space-y-3">
            {recap.isShortSession && (
              <p className="text-xs text-[#A1A1AA] px-1">
                Short session note — summary reflects only what was shared so far.
              </p>
            )}

            <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-start gap-3">
              <MessageSquare className="w-5 h-5 text-[#A1A1AA] mt-0.5 shrink-0" />
              <div>
                <p className="text-xs text-[#8E8E98]">What happened</p>
                <p className="font-semibold text-base text-[#F5F5F5] mt-0.5">{recap.topic}</p>
                <p className="text-sm text-[#D4D4D8] mt-1 leading-relaxed">
                  {recap.whatHappened || recap.keep}
                </p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 mt-0.5 shrink-0" />
              <div>
                <p className="text-xs text-[#8E8E98]">Conclusion</p>
                <p className="text-sm text-[#F5F5F5] mt-0.5 leading-relaxed">
                  {recap.conclusion || recap.nextAttempt}
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="space-y-3 pt-2">
          <button
            type="button"
            disabled={recapLoading || savingSession}
            onClick={() => void handleSaveRecapSession()}
            className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-50 text-white font-semibold"
          >
            {savingSession ? 'Saving...' : 'Save to Sessions Summary'}
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('home')}
            className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium"
          >
            Back home
          </button>
        </div>
      </div>
    );
  }

  // --- 4. ACTIVE COACHING SESSION (VOICE + KEYBOARD + ERROR RECOVERY) ---
  const intensityLabel = (INTENSITY_META[user.intensity] ?? INTENSITY_META.straight_talk).label;
  const lastCoachTurn = [...turns].reverse().find((t) => t.role === 'coach');

  const statusText =
    errorState?.kind === 'offline'
      ? 'Offline'
      : lifecycle === 'connecting'
        ? 'Connecting live voice...'
        : lifecycle === 'reconnecting'
          ? 'Reconnecting...'
          : lifecycle === 'listening' && isMicCapturing
            ? 'Listening...'
            : lifecycle === 'processing'
              ? 'Thinking...'
              : lifecycle === 'speaking'
                ? 'Speaking'
                : liveModeActive
                  ? 'Live voice ready'
                  : 'Ready';

  return (
    <div className="min-h-[calc(100vh-64px)] flex flex-col max-w-4xl mx-auto w-full px-4 pt-3 pb-24 lg:pb-8">
      {/* Session Header */}
      <header className="flex items-center justify-between gap-2 pb-3 border-b border-[#23232A]">
        <button
          type="button"
          aria-label="End and leave session"
          onClick={() => {
            teardownAudioAndSockets();
            onViewModeChange('home');
          }}
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <div className="text-center min-w-0">
          <p className="font-bold italic text-base text-[#F5F5F5] truncate">{intensityLabel}</p>
          <p className="text-xs text-[#A1A1AA] tabular-nums inline-flex items-center justify-center gap-1.5">
            <span>{statusText}</span>
            <span aria-hidden="true">·</span>
            <span
              className={`inline-flex items-center gap-1 font-medium ${
                secondsLeft <= 30 ? 'text-amber-400' : 'text-[#D4D4D8]'
              }`}
            >
              <Clock className="w-3 h-3" />
              {formatSessionTimer(secondsLeft)} left
            </span>
          </p>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Toggle conversation transcript"
            onClick={() => setShowTranscriptDrawer((v) => !v)}
            className={`min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl ${
              showTranscriptDrawer ? 'bg-[#26262F] text-[#F5F5F5]' : 'text-[#A1A1AA] hover:bg-[#1B1B1F]'
            }`}
          >
            <History className="w-5 h-5" />
          </button>
          {lastCoachTurn && (
            <button
              type="button"
              aria-label="Report coach response"
              onClick={() => onReportResponse(lastCoachTurn.text)}
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-[#A1A1AA] hover:text-[#F5F5F5] hover:bg-[#1B1B1F]"
            >
              <Flag className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Error Recovery Views (Offline / Mic Denied / Service Error) */}
      {errorState ? (
        <div className="flex-1 flex flex-col items-center justify-center py-8 text-center max-w-md mx-auto w-full space-y-5">
          <CoachAvatar
            variant="portrait"
            expression={errorState.kind === 'offline' ? 'reconnecting' : 'analytical'}
            reducedMotion={user.preferences.reducedMotion}
          />

          <div className="space-y-2">
            <h2 className="text-2xl font-bold">
              {errorState.kind === 'offline'
                ? "You're offline."
                : errorState.kind === 'mic_denied'
                  ? 'Your microphone is off.'
                  : "Couldn't get a reply."}
            </h2>
            <p className="text-sm text-[#A1A1AA]">{errorState.message}</p>
          </div>

          <div className="w-full space-y-3">
            {errorState.kind === 'mic_denied' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setErrorState(null);
                    void handleStartRecording();
                  }}
                  className="w-full min-h-[50px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold"
                >
                  Retry microphone
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorState(null);
                    setInputMode('keyboard');
                  }}
                  className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium inline-flex items-center justify-center gap-2"
                >
                  <Keyboard className="w-4 h-4" />
                  Use keyboard
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setErrorState(null);
                    setLifecycle('idle');
                    if (lastFailedPrompt) {
                      void sendCoachTurnToServer({ message: lastFailedPrompt });
                    }
                  }}
                  className="w-full min-h-[50px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
                >
                  <RefreshCw className="w-4 h-4" />
                  Try again
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorState(null);
                    onViewModeChange('home');
                  }}
                  className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium"
                >
                  Back home
                </button>
              </>
            )}
          </div>

          {errorState.kind === 'offline' && (
            <p className="text-xs text-[#8E8E98] inline-flex items-center gap-1.5">
              <WifiOff className="w-3.5 h-3.5" />
              Your microphone is stopped.
            </p>
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col justify-between pt-4 gap-5">
          {/* Coach Stage + Live Captions */}
          <div className="flex-1 flex flex-col items-center justify-center text-center space-y-4">
            <CoachAvatar
              variant="portrait"
              useRiggedStage
              expression={emotion}
              lifecycle={lifecycle}
              isMicCapturing={isMicCapturing}
              audioLevel={audioLevel}
              action={activeAction}
              actionNonce={actionNonce}
              onTapCoach={lifecycle === 'idle' ? handleTapCoach : undefined}
              reducedMotion={user.preferences.reducedMotion}
              showBurgundyGlow={lifecycle === 'speaking' || isMicCapturing}
              className="h-[205px] sm:h-[235px]"
            />

            {/* Explicit status label (never says Listening unless mic is capturing) */}
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-[#1B1B1F] border border-[#2C2C33] text-xs font-medium text-[#E4E4E7]">
              {lifecycle === 'listening' && isMicCapturing ? (
                <Mic className="w-3.5 h-3.5 text-[#E53935]" />
              ) : lifecycle === 'speaking' ? (
                <Volume2 className="w-3.5 h-3.5 text-[#E53935]" />
              ) : null}
              <span>{statusText}</span>
            </div>

            {/* Captions */}
            {captionsEnabled && (
              <div className="max-w-lg mx-auto px-2">
                <p className="text-lg sm:text-xl font-semibold leading-snug text-[#F5F5F5]">
                  &ldquo;{currentCaption}&rdquo;
                </p>
                {lastCoachTurn?.exampleLine && lifecycle !== 'processing' && (
                  <p className="mt-2 text-xs text-[#A1A1AA]">
                    Try saying: <span className="text-[#E4E4E7]">&ldquo;{lastCoachTurn.exampleLine}&rdquo;</span>
                  </p>
                )}
              </div>
            )}

            {/* Audio Waveform (visible in voice mode) */}
            {inputMode === 'voice' && (
              <WaveformBars
                bars={waveBars}
                active={isMicCapturing || lifecycle === 'speaking'}
                subtle={!isMicCapturing && lifecycle !== 'speaking'}
              />
            )}

            {/* Inline Transcript Drawer (when toggled or in keyboard mode) */}
            {(showTranscriptDrawer || inputMode === 'keyboard') && turns.length > 0 && (
              <div className="w-full max-w-xl max-h-[220px] overflow-y-auto space-y-2.5 text-left px-1 pt-2">
                {turns.map((turn) => (
                  <div
                    key={turn.id}
                    className={`flex items-start gap-2.5 ${
                      turn.role === 'user' ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    {turn.role !== 'user' && (
                      <CoachAvatar variant="mini" expression={turn.expression || 'straight_talk'} />
                    )}
                    <div
                      className={`max-w-[82%] px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed ${
                        turn.role === 'user'
                          ? 'bg-[#2A2A32] text-[#F5F5F5]'
                          : 'bg-[#1B1B1F] border border-[#2C2C33] text-[#E4E4E7]'
                      }`}
                    >
                      {turn.text}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Bottom Interaction Controls */}
          <div className="w-full max-w-xl mx-auto space-y-3">
            {inputMode === 'keyboard' ? (
              <form onSubmit={handleSendText} className="space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    disabled={lifecycle === 'processing'}
                    placeholder="Type what happened or what you want to say..."
                    aria-label="Message to coach"
                    className="flex-1 min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
                  />
                  <button
                    type="submit"
                    disabled={!draftText.trim() || lifecycle === 'processing'}
                    aria-label="Send message"
                    className="min-w-[48px] min-h-[48px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-40 text-white inline-flex items-center justify-center shrink-0"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setInputMode('voice')}
                    className="min-h-[44px] px-2 rounded-xl border border-[#32323A] hover:bg-[#1B1B1F] text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Mic className="w-4 h-4 shrink-0" />
                    <span>Voice</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpeakerMuted((m) => !m)}
                    className="min-h-[44px] px-2 rounded-xl border border-[#32323A] hover:bg-[#1B1B1F] text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    {speakerMuted ? (
                      <VolumeX className="w-4 h-4 shrink-0" />
                    ) : (
                      <Volume2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>{speakerMuted ? 'Muted' : 'Speaker'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleEndSession()}
                    className="min-h-[44px] px-2 rounded-xl border border-[#E53935]/50 text-[#FF8A87] hover:bg-[#2A1517] text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <PhoneOff className="w-4 h-4 shrink-0" />
                    <span>End session</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                {/* Primary Voice Action Button */}
                <div className="flex flex-col items-center gap-2">
                  {lifecycle === 'speaking' ? (
                    <button
                      type="button"
                      onClick={handleStopCoachSpeech}
                      className="w-full min-h-[54px] rounded-2xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
                    >
                      <Square className="w-4 h-4 fill-current" />
                      Stop reply
                    </button>
                  ) : isMicCapturing ? (
                    <>
                      <button
                        type="button"
                        aria-label="Stop and send voice message"
                        onClick={() => void handleStopAndSendVoice()}
                        className="w-20 h-20 rounded-full bg-[#E53935] hover:bg-[#F04540] text-white inline-flex items-center justify-center shadow-[0_0_28px_rgba(229,57,53,0.45)] active:scale-95 transition-transform"
                      >
                        <Square className="w-7 h-7 fill-current" />
                      </button>
                      <span className="text-xs font-semibold text-[#F5F5F5]">Stop &amp; send</span>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={lifecycle === 'processing' || lifecycle === 'connecting'}
                        aria-label="Start speaking to coach"
                        onClick={() => void handleStartRecording()}
                        className="w-20 h-20 rounded-full bg-[#E53935] hover:bg-[#F04540] disabled:opacity-45 text-white inline-flex items-center justify-center shadow-[0_0_24px_rgba(229,57,53,0.38)] active:scale-95 transition-transform"
                      >
                        <Mic className="w-8 h-8" />
                      </button>
                      <span className="text-xs font-medium text-[#A1A1AA]">
                        {lifecycle === 'connecting'
                          ? 'Connecting live voice...'
                          : lifecycle === 'processing'
                            ? 'Coach is thinking...'
                            : 'Tap to speak live · or switch to keyboard'}
                      </span>
                    </>
                  )}
                </div>

                {/* Secondary Voice Controls (distinct Microphone vs Speaker controls) */}
                <div className="grid grid-cols-4 gap-2 pt-1">
                  {isMicCapturing ? (
                    <button
                      type="button"
                      onClick={handleDiscardRecording}
                      className="min-h-[52px] rounded-xl bg-[#1B1B1F] border border-[#2C2C33] hover:bg-[#24242B] flex flex-col items-center justify-center gap-1 text-[11px] text-[#D4D4D8]"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Discard</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCaptionsEnabled((c) => !c)}
                      className="min-h-[52px] rounded-xl bg-[#1B1B1F] border border-[#2C2C33] hover:bg-[#24242B] flex flex-col items-center justify-center gap-1 text-[11px] text-[#D4D4D8]"
                    >
                      <span className="font-bold text-xs">{captionsEnabled ? 'CC On' : 'CC Off'}</span>
                      <span>Captions</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      liveClientRef.current?.stopMicCapture(false);
                      setIsMicCapturing(false);
                      setInputMode('keyboard');
                    }}
                    className="min-h-[52px] rounded-xl bg-[#1B1B1F] border border-[#2C2C33] hover:bg-[#24242B] flex flex-col items-center justify-center gap-1 text-[11px] text-[#D4D4D8]"
                  >
                    <Keyboard className="w-4 h-4" />
                    <span>Keyboard</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSpeakerMuted((m) => !m)}
                    aria-label={speakerMuted ? 'Unmute coach speaker' : 'Mute coach speaker'}
                    className="min-h-[52px] rounded-xl bg-[#1B1B1F] border border-[#2C2C33] hover:bg-[#24242B] flex flex-col items-center justify-center gap-1 text-[11px] text-[#D4D4D8]"
                  >
                    {speakerMuted ? (
                      <VolumeX className="w-4 h-4 text-[#E53935]" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                    <span>{speakerMuted ? 'Muted' : 'Speaker'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleEndSession()}
                    aria-label="End coaching session"
                    className="min-h-[52px] rounded-xl bg-[#271517] border border-[#E53935]/40 hover:bg-[#341A1D] flex flex-col items-center justify-center gap-1 text-[11px] text-[#FF9B98]"
                  >
                    <PhoneOff className="w-4 h-4" />
                    <span>End</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
