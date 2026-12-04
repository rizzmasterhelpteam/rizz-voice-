import { canUseAi } from '../lib/policy';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Coffee,
  HeartCrack,
  Lightbulb,
  MessageSquare,
  Mic,
  PenLine,
  RotateCcw,
  Send,
  Shield,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  CoachExpression,
  ConversationTurn,
  CustomPracticeScenarioInput,
  DailyUsageState,
  PracticeFeedback,
  PracticeScenario,
  PracticeScenarioId,
  SavedSession,
  SessionLifecycleState,
  UserProfile,
} from '../types';
import { PRACTICE_SCENARIOS } from '../lib/policy';
import {
  COACH_ACTIONS,
  selectCoachActionForTurn,
  type CoachActionId,
} from '../lib/coachActions';
import { apiClient, ApiError } from '../lib/client';
import { CoachAudioPlayer, TurnAudioRecorder } from '../lib/live';
import { CoachAvatar } from './CoachAvatar';

interface PracticeScreensProps {
  user: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
  onUsageUpdated: (usage: DailyUsageState) => void;
  onSessionSaved: (session: SavedSession) => void;
  onRequireSubscription: () => void;
  onBackHome: () => void;
}

const SCENARIO_ICON: Record<PracticeScenarioId, React.ReactNode> = {
  break_the_ice: <Coffee className="w-5 h-5" />,
  second_date: <Calendar className="w-5 h-5" />,
  set_boundary: <Shield className="w-5 h-5" />,
  handle_rejection: <HeartCrack className="w-5 h-5" />,
  custom: <PenLine className="w-5 h-5" />,
};

export const PracticeScreens: React.FC<PracticeScreensProps> = ({
  user,
  onUserUpdated,
  onUsageUpdated,
  onSessionSaved,
  onRequireSubscription,
  onBackHome,
}) => {
  const [activeScenario, setActiveScenario] = useState<PracticeScenario | null>(null);
  const [activeCustomScenario, setActiveCustomScenario] =
    useState<CustomPracticeScenarioInput | null>(null);
  const [stage, setStage] = useState<'select' | 'custom_setup' | 'roleplay' | 'feedback'>('select');
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [expression, setExpression] = useState<CoachExpression>('playful');
  const [lifecycle, setLifecycle] = useState<SessionLifecycleState>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [activeAction, setActiveAction] = useState<CoachActionId | null>(null);
  const [actionNonce, setActionNonce] = useState(0);
  const [feedback, setFeedback] = useState<PracticeFeedback | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [usedVoiceInSession, setUsedVoiceInSession] = useState(false);

  // Custom scenario setup fields
  const [customTitle, setCustomTitle] = useState('');
  const [customSituation, setCustomSituation] = useState('');
  const [customOpeningLine, setCustomOpeningLine] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  const playerRef = useRef<CoachAudioPlayer | null>(null);
  const recorderRef = useRef<TurnAudioRecorder | null>(null);
  const actionTimerRef = useRef<number | null>(null);
  const pendingActionRef = useRef<CoachActionId | null>(null);
  const turnsRef = useRef<ConversationTurn[]>(turns);
  turnsRef.current = turns;

  const cleanupMedia = () => {
    recorderRef.current?.discard();
    recorderRef.current = null;
    setIsRecording(false);
    playerRef.current?.dispose();
    playerRef.current = null;
    setAudioLevel(0);
  };

  useEffect(() => {
    return () => {
      if (actionTimerRef.current !== null) {
        window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = null;
      }
      cleanupMedia();
    };
  }, []);

  const triggerPracticeAction = (act: CoachActionId, holdMs?: number) => {
    if (actionTimerRef.current !== null) {
      window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = null;
    }
    setActiveAction(act);
    setActionNonce((n) => n + 1);
    actionTimerRef.current = window.setTimeout(() => {
      setActiveAction(null);
      actionTimerRef.current = null;
    }, holdMs ?? COACH_ACTIONS[act].durationMs);
  };

  const launchScenario = (
    scenario: PracticeScenario,
    customInput: CustomPracticeScenarioInput | null = null
  ) => {
    if (!canUseAi(user)) {
      onRequireSubscription();
      return;
    }
    cleanupMedia();
    setActiveScenario(scenario);
    setActiveCustomScenario(customInput);
    setTurns([
      {
        id: `rp_open_${Date.now()}`,
        role: 'roleplay',
        text: scenario.openingLine,
        timestamp: new Date().toISOString(),
      },
    ]);
    setDraft('');
    setFeedback(null);
    setError(null);
    setUsedVoiceInSession(false);
    setExpression('playful');
    setLifecycle('idle');
    triggerPracticeAction(scenario.id === 'set_boundary' ? 'hold_up' : 'point', 1500);
    setStage('roleplay');
  };

  const handleLaunchCustomScenario = (e: React.FormEvent) => {
    e.preventDefault();
    const title = customTitle.trim();
    const situation = customSituation.trim();
    const openingLine = customOpeningLine.trim();

    if (!title) {
      setCustomError('Add a short title for your scenario.');
      return;
    }
    if (!situation) {
      setCustomError('Describe the situation briefly so the scene partner can stay in character.');
      return;
    }
    setCustomError(null);

    const customInput: CustomPracticeScenarioInput = {
      title,
      settingDescription: situation,
      openingLine: openingLine || undefined,
    };

    const customScenarioObj: PracticeScenario = {
      id: 'custom',
      title,
      subtitle: situation,
      settingTitle: title,
      settingDescription: situation,
      openingLine: openingLine || "Hey, got a second? What's on your mind?",
      goalHint: 'Stay relaxed, clear, and honest in your own voice.',
    };

    launchScenario(customScenarioObj, customInput);
  };

  const submitRoleplayTurn = async (payload: {
    message?: string;
    audioBase64?: string;
    audioMimeType?: string;
  }) => {
    if (!activeScenario || busy) return;
    if (!canUseAi(user)) {
      onRequireSubscription();
      return;
    }

    const typedMsg = payload.message?.trim() || '';
    if (!typedMsg && !payload.audioBase64) return;

    setError(null);
    setBusy(true);
    setLifecycle('processing');
    playerRef.current?.stopPlayback();

    const pendingId = `u_pending_${Date.now()}`;
    const baseHistory = turnsRef.current;
    if (typedMsg) {
      setTurns([
        ...baseHistory,
        {
          id: pendingId,
          role: 'user',
          text: typedMsg,
          timestamp: new Date().toISOString(),
        },
      ]);
    }

    try {
      const res = await apiClient.sendPracticeTurn({
        scenarioId: activeScenario.id,
        customScenario: activeCustomScenario ?? undefined,
        message: typedMsg || undefined,
        audioBase64: payload.audioBase64,
        audioMimeType: payload.audioMimeType,
        history: baseHistory,
        intensity: user.intensity,
        spokenReplies: user.preferences.spokenReplies,
      });

      const resolvedUserText = res.userTranscript || typedMsg;
      const userTurn: ConversationTurn = {
        id: `u_${Date.now()}`,
        role: 'user',
        text: resolvedUserText,
        timestamp: new Date().toISOString(),
      };
      const partnerTurn: ConversationTurn = {
        id: `rp_${Date.now() + 1}`,
        role: 'roleplay',
        text: res.roleplayLine,
        expression: res.expression,
        timestamp: new Date().toISOString(),
      };

      setTurns((prev) => [...prev.filter((t) => t.id !== pendingId), userTurn, partnerTurn]);
      setExpression(res.expression);
      onUsageUpdated(res.usage);

      const nextAction = selectCoachActionForTurn({
        expression: res.expression,
        reply: res.roleplayLine,
        turnIndex: baseHistory.length + 1,
      });

      if (res.audio && user.preferences.spokenReplies) {
        pendingActionRef.current = nextAction;
        if (!playerRef.current) {
          playerRef.current = new CoachAudioPlayer(
            (lvl) => setAudioLevel(lvl),
            (audible) => {
              setLifecycle((prev) => {
                if (audible) {
                  setActiveAction(null);
                  return 'speaking';
                }
                if (prev === 'speaking') {
                  const queued = pendingActionRef.current;
                  pendingActionRef.current = null;
                  if (queued) triggerPracticeAction(queued);
                  return 'idle';
                }
                return prev;
              });
            }
          );
        }
        try {
          await playerRef.current.playWavBase64(res.audio.base64Wav);
        } catch {
          pendingActionRef.current = null;
          setLifecycle('idle');
          triggerPracticeAction(nextAction);
        }
      } else {
        setLifecycle('idle');
        triggerPracticeAction(nextAction);
      }
    } catch (err) {
      setTurns((prev) => prev.filter((t) => t.id !== pendingId));
      setLifecycle('idle');
      if (err instanceof ApiError && (err.status === 402 || err.code === 'SUBSCRIPTION_REQUIRED')) {
        onRequireSubscription();
        return;
      }
      if (typedMsg) {
        setDraft(typedMsg);
      }
      setError(err instanceof ApiError ? err.message : 'Unable to continue roleplay right now.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendRoleplayReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const userMsg = draft.trim();
    if (!userMsg || busy) return;
    setDraft('');
    await submitRoleplayTurn({ message: userMsg });
  };

  const handleStartPracticeVoice = async () => {
    if (busy || isRecording) return;
    setError(null);
    if (!user.preferences.microphoneConsentGranted) {
      const allow = window.confirm('Allow microphone use? Your practice audio is sent to Gemini to transcribe your reply.');
      if (!allow) return;
      try {
        const updated = await apiClient.updateProfile({ preferences: { microphoneConsentGranted: true } });
        onUserUpdated(updated.user);
      } catch {
        setError('Could not save microphone permission. Try again or type your reply.');
        return;
      }
    }
    playerRef.current?.stopPlayback();
    try {
      const rec = new TurnAudioRecorder();
      await rec.start((bars) => {
        const avg = bars.reduce((sum, v) => sum + v, 0) / Math.max(1, bars.length);
        setAudioLevel(avg);
      });
      recorderRef.current = rec;
      setIsRecording(true);
      setUsedVoiceInSession(true);
      setLifecycle('listening');
    } catch {
      setError('Microphone unavailable. Allow mic access or type your reply below.');
      setIsRecording(false);
      setLifecycle('idle');
    }
  };

  const handleStopPracticeVoice = async () => {
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    setIsRecording(false);
    setAudioLevel(0);
    const clip = await rec.stopAndGetClip();
    if (!clip) {
      setLifecycle('idle');
      setError('Recording was too short. Hold for a second or type your reply.');
      return;
    }
    await submitRoleplayTurn({ audioBase64: clip.base64, audioMimeType: clip.mimeType });
  };

  const handleDiscardPracticeVoice = () => {
    recorderRef.current?.discard();
    recorderRef.current = null;
    setIsRecording(false);
    setAudioLevel(0);
    setLifecycle('idle');
  };

  const handleGetCoachFeedback = async () => {
    if (!activeScenario || busy) return;
    if (!canUseAi(user)) {
      onRequireSubscription();
      return;
    }
    cleanupMedia();
    setError(null);
    setBusy(true);
    try {
      const res = await apiClient.requestPracticeFeedback({
        scenarioId: activeScenario.id,
        customScenario: activeCustomScenario ?? undefined,
        history: turns,
        intensity: user.intensity,
        inputChannel: usedVoiceInSession ? 'voice' : 'text',
      });
      setFeedback(res.feedback);
      setExpression(res.expression);
      onUsageUpdated(res.usage);
      setActiveAction(
        selectCoachActionForTurn({
          expression: res.expression,
          reply: res.feedback.whatWorked,
          exampleLine: res.feedback.exampleLine,
          isPracticeFeedback: true,
        })
      );
      setActionNonce((n) => n + 1);
      setStage('feedback');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 402 || err.code === 'SUBSCRIPTION_REQUIRED')) {
        onRequireSubscription();
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Unable to generate feedback right now.');
    } finally {
      setBusy(false);
    }
  };

  const handleTryAgain = () => {
    if (!activeScenario) return;
    launchScenario(activeScenario, activeCustomScenario);
  };

  const handleFinishPractice = async () => {
    if (!activeScenario) return;
    cleanupMedia();
    try {
      const saved = await apiClient.saveSession({
        title: activeScenario.title,
        summary: feedback
          ? `Practiced ${activeScenario.title}. ${feedback.whatWorked}`
          : activeScenario.subtitle,
        mode: 'practice',
        scenarioId: activeScenario.id,
        turns,
        recap: feedback
          ? {
              topic: activeScenario.title,
              whatHappened: `You practiced "${activeScenario.title}". ${feedback.whatWorked}`,
              conclusion: feedback.improvement,
              keep: feedback.whatWorked,
              improve: feedback.improvement,
              nextAttempt: feedback.exampleLine,
              isShortSession: turns.filter((t) => t.role === 'user').length < 2,
            }
          : undefined,
      });
      onSessionSaved(saved.session);
    } catch {
      // Allow exiting cleanly
    }
    setStage('select');
    setActiveScenario(null);
    setActiveCustomScenario(null);
    onBackHome();
  };

  // --- 1. CUSTOM SCENARIO SETUP ---
  if (stage === 'custom_setup') {
    return (
      <div className="px-5 pt-4 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setCustomError(null);
              setStage('select');
            }}
            aria-label="Back to practice scenarios"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="text-xs font-semibold text-[#E53935]">Custom practice</span>
          <span className="w-[44px]" aria-hidden="true" />
        </div>

        <div className="space-y-1.5">
          <h1 className="text-3xl font-bold tracking-tight leading-tight">Build your scene.</h1>
          <p className="text-sm text-[#A1A1AA]">
            Set up any conversation you want to rehearse—dating, boundaries, or tough talks.
          </p>
        </div>

        {customError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-xs text-[#FFD2D0]"
          >
            {customError}
          </div>
        )}

        <form onSubmit={handleLaunchCustomScenario} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="custom-scenario-title" className="block text-sm font-medium text-[#F5F5F5]">
              Scenario title
            </label>
            <input
              id="custom-scenario-title"
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="e.g., Asking someone out after class"
              maxLength={80}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="custom-scenario-situation"
              className="block text-sm font-medium text-[#F5F5F5]"
            >
              What&apos;s the situation?
            </label>
            <textarea
              id="custom-scenario-situation"
              rows={3}
              value={customSituation}
              onChange={(e) => setCustomSituation(e.target.value)}
              placeholder="Describe who you're talking to, where you are, and what you want to practice."
              maxLength={400}
              className="w-full p-3.5 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="custom-scenario-opening"
              className="block text-sm font-medium text-[#F5F5F5]"
            >
              Their opening line <span className="text-[#8E8E98] font-normal">(optional)</span>
            </label>
            <input
              id="custom-scenario-opening"
              type="text"
              value={customOpeningLine}
              onChange={(e) => setCustomOpeningLine(e.target.value)}
              placeholder="e.g., Hey! Good seeing you here—how's your week going?"
              maxLength={200}
              className="w-full min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
            />
          </div>

          <div className="space-y-2.5 pt-2">
            <button
              type="submit"
              className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
            >
              <span>Start practice</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setStage('select')}
              className="w-full min-h-[46px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-sm font-medium text-[#D4D4D8]"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    );
  }

  // --- 2. SCENARIO SELECTION (Custom scenario in the last spot) ---
  if (stage === 'select' || !activeScenario) {
    return (
      <div className="px-5 pt-4 pb-24 lg:pb-10 max-w-4xl mx-auto w-full space-y-6">
        <div className="grid grid-cols-5 items-center gap-4">
          <div className="col-span-3 space-y-1.5">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight">
              Practice makes natural.
            </h1>
            <p className="text-sm sm:text-base text-[#A1A1AA]">
              Fictional conversation scenarios to build confidence and sharpen your next line.
            </p>
          </div>
          <div className="col-span-2">
            <CoachAvatar
              variant="portrait"
              expression="playful"
              reducedMotion={user.preferences.reducedMotion}
              className="h-[150px] sm:h-[180px]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {PRACTICE_SCENARIOS.map((scenario) => (
            <button
              key={scenario.id}
              type="button"
              onClick={() => launchScenario(scenario)}
              className="w-full p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] hover:border-[#E53935]/70 text-left flex items-center gap-4 min-h-[82px] transition-colors"
            >
              <span className="w-11 h-11 rounded-xl bg-[#25252D] text-[#F5F5F5] inline-flex items-center justify-center shrink-0">
                {SCENARIO_ICON[scenario.id]}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block font-semibold text-base text-[#F5F5F5]">
                  {scenario.title}
                </span>
                <span className="block text-sm text-[#A1A1AA] mt-0.5">
                  {scenario.subtitle}
                </span>
              </span>
              <ArrowRight className="w-4 h-4 text-[#8E8E98] shrink-0" />
            </button>
          ))}

          {/* Custom scenario always in the last spot */}
          <button
            type="button"
            onClick={() => {
              if (!canUseAi(user)) {
                onRequireSubscription();
                return;
              }
              setCustomError(null);
              setStage('custom_setup');
            }}
            className="w-full md:col-span-2 p-4 rounded-2xl bg-[#1B1B1F] border border-dashed border-[#3B3B45] hover:border-[#E53935]/80 text-left flex items-center gap-4 min-h-[82px] transition-colors"
          >
            <span className="w-11 h-11 rounded-xl bg-[#291719] text-[#FF8A87] inline-flex items-center justify-center shrink-0">
              {SCENARIO_ICON.custom}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block font-semibold text-base text-[#F5F5F5]">
                Custom scenario
              </span>
              <span className="block text-sm text-[#A1A1AA] mt-0.5">
                Create your own real-life conversation to practice.
              </span>
            </span>
            <ArrowRight className="w-4 h-4 text-[#8E8E98] shrink-0" />
          </button>
        </div>
      </div>
    );
  }

  // --- 3. COACH FEEDBACK SCREEN ---
  if (stage === 'feedback' && feedback) {
    return (
      <div className="px-5 pt-4 pb-24 lg:pb-10 max-w-lg mx-auto w-full space-y-5">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setStage('roleplay')}
            aria-label="Back to roleplay"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="text-xs font-semibold text-[#E53935]">AI Coach Feedback</span>
          <span className="w-[44px]" aria-hidden="true" />
        </div>

        <div className="grid grid-cols-5 items-center gap-3">
          <div className="col-span-3">
            <h1 className="text-3xl font-bold tracking-tight leading-tight">
              Here&apos;s the honest version.
            </h1>
            <p className="mt-1.5 text-sm text-[#A1A1AA]">
              Straightforward feedback for <span className="text-[#F5F5F5]">{activeScenario.title}</span>.
            </p>
          </div>
          <div className="col-span-2">
            <CoachAvatar
              variant="portrait"
              expression={expression}
              action={activeAction ?? 'approve'}
              actionNonce={actionNonce}
              reducedMotion={user.preferences.reducedMotion}
              className="h-[145px]"
            />
          </div>
        </div>

        <div className="space-y-3">
          <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold text-sm text-[#F5F5F5]">What worked</p>
              <p className="text-sm text-[#D4D4D8] mt-1">{feedback.whatWorked}</p>
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] space-y-3">
            <div className="flex items-start gap-3">
              <Lightbulb className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold text-sm text-[#F5F5F5]">Try this</p>
                <p className="text-sm text-[#D4D4D8] mt-1">{feedback.improvement}</p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#141417] border border-[#2C2C33] flex items-start gap-2.5">
              <MessageSquare className="w-4 h-4 text-[#A1A1AA] mt-0.5 shrink-0" />
              <div>
                <p className="text-xs text-[#8E8E98]">Example alternative</p>
                <p className="text-sm italic text-[#F5F5F5] mt-0.5">
                  &ldquo;{feedback.exampleLine}&rdquo;
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3 pt-2">
          <button
            type="button"
            onClick={handleTryAgain}
            className="w-full min-h-[52px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold inline-flex items-center justify-center gap-2"
          >
            <RotateCcw className="w-4 h-4" />
            Try again
          </button>
          <button
            type="button"
            onClick={() => void handleFinishPractice()}
            className="w-full min-h-[48px] rounded-xl border border-[#34343D] hover:bg-[#1B1B1F] text-[#F5F5F5] font-medium"
          >
            Save &amp; finish practice
          </button>
        </div>
      </div>
    );
  }

  // --- 4. ACTIVE FICTIONAL ROLEPLAY ---
  const userTurnCount = turns.filter((t) => t.role === 'user').length;

  return (
    <div className="px-4 pt-3 pb-24 lg:pb-10 max-w-2xl mx-auto w-full flex flex-col min-h-[calc(100vh-72px)]">
      <header className="flex items-center justify-between pb-3 border-b border-[#23232A]">
        <button
          type="button"
          onClick={() => {
            cleanupMedia();
            setStage('select');
          }}
          aria-label="Back to practice scenarios"
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl hover:bg-[#1B1B1F]"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="text-center min-w-0 px-2">
          <p className="text-xs font-semibold text-[#E53935]">Fictional roleplay</p>
          <h1 className="text-base font-bold text-[#F5F5F5] truncate">{activeScenario.title}</h1>
        </div>
        <span className="w-[44px]" aria-hidden="true" />
      </header>

      {/* Scenario Context Card */}
      <div className="mt-4 p-4 rounded-2xl bg-[#1B1B1F] border border-[#2C2C33] flex items-center gap-4">
        <CoachAvatar
          variant="compact"
          useRiggedStage
          expression={expression}
          lifecycle={busy ? 'processing' : lifecycle}
          isMicCapturing={isRecording}
          audioLevel={audioLevel}
          action={busy ? null : activeAction}
          actionNonce={actionNonce}
          reducedMotion={user.preferences.reducedMotion}
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#F5F5F5]">{activeScenario.settingTitle}</p>
          <p className="text-xs text-[#A1A1AA] mt-1 leading-relaxed">
            {activeScenario.settingDescription}
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="mt-3 p-3 rounded-xl bg-[#3A1618] border border-[#E53935]/40 text-xs text-[#FFD2D0]">
          {error}
        </div>
      )}

      {/* Roleplay Exchange */}
      <div className="flex-1 py-4 space-y-3 overflow-y-auto">
        {turns.map((turn) => (
          <div
            key={turn.id}
            className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <span className="text-[11px] text-[#8E8E98] mb-1 px-1">
              {turn.role === 'user' ? 'You' : 'Scene partner (AI roleplay)'}
            </span>
            <div
              className={`max-w-[85%] px-4 py-3 rounded-2xl text-sm leading-relaxed ${
                turn.role === 'user'
                  ? 'bg-[#E53935] text-white'
                  : 'bg-[#1F1F26] border border-[#2E2E37] text-[#F5F5F5]'
              }`}
            >
              {turn.text}
            </div>
          </div>
        ))}
        {busy && (
          <p className="text-xs text-[#A1A1AA] px-1">Responding...</p>
        )}
      </div>

      {/* Input (Voice or Text) + Feedback Action */}
      <div className="space-y-2.5 pt-2 border-t border-[#23232A]">
        {isRecording ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDiscardPracticeVoice}
              aria-label="Discard recording"
              className="min-w-[48px] min-h-[48px] rounded-xl border border-[#32323A] hover:bg-[#1B1B1F] text-[#D4D4D8] inline-flex items-center justify-center shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleStopPracticeVoice()}
              className="flex-1 min-h-[48px] rounded-xl bg-[#E53935] hover:bg-[#F04540] text-white font-semibold text-sm inline-flex items-center justify-center gap-2"
            >
              <Square className="w-4 h-4 fill-current" />
              <span>Listening… Tap to send</span>
            </button>
          </div>
        ) : (
          <form onSubmit={handleSendRoleplayReply} className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStartPracticeVoice()}
              aria-label="Speak your roleplay reply"
              className="min-w-[48px] min-h-[48px] rounded-xl bg-[#1B1B1F] border border-[#32323A] hover:border-[#E53935] disabled:opacity-40 text-[#F5F5F5] inline-flex items-center justify-center shrink-0"
            >
              <Mic className="w-4 h-4" />
            </button>
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={busy}
              placeholder="Speak or type your response..."
              aria-label="Your roleplay reply"
              className="flex-1 min-h-[48px] px-4 rounded-xl bg-[#1B1B1F] border border-[#32323A] text-sm text-[#F5F5F5] placeholder-[#71717A] focus:outline-none focus:border-[#E53935]"
            />
            <button
              type="submit"
              disabled={!draft.trim() || busy}
              aria-label="Send roleplay reply"
              className="min-w-[48px] min-h-[48px] rounded-xl bg-[#E53935] hover:bg-[#F04540] disabled:opacity-40 text-white inline-flex items-center justify-center shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={userTurnCount === 0 || busy || isRecording}
            onClick={() => void handleGetCoachFeedback()}
            className="flex-1 min-h-[46px] rounded-xl bg-[#23232B] border border-[#34343F] hover:border-[#E53935] disabled:opacity-45 text-sm font-semibold text-[#F5F5F5]"
          >
            Get coach feedback
          </button>
          <button
            type="button"
            onClick={() => {
              cleanupMedia();
              setStage('select');
            }}
            className="min-h-[46px] px-4 rounded-xl border border-[#32323A] hover:bg-[#1B1B1F] text-sm text-[#A1A1AA]"
          >
            Exit
          </button>
        </div>
      </div>
    </div>
  );
};
