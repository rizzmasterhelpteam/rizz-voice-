import React, { useEffect, useId, useRef, useState } from 'react';
import type { CoachExpression, SessionLifecycleState } from '../types';
import { resolveCoachDisplayExpression } from '../lib/policy';
import {
  COACH_ACTIONS,
  ensureCoachSpriteDecoded,
  isCoachSpriteDecoded,
  preloadAllCoachSprites,
  resolveActiveCoachAction,
  type CoachActionId,
} from '../lib/coachActions';

interface CoachAvatarProps {
  expression?: CoachExpression;
  lifecycle?: SessionLifecycleState;
  isMicCapturing?: boolean;
  audioLevel?: number; // 0..1 smoothed audible playback amplitude
  /** Optional physical movement action from the 6-pose coach action sheet */
  action?: CoachActionId | null;
  /** Increment to replay the same action animation cleanly */
  actionNonce?: number;
  /** Optional interactive tap callback when the user taps the coach while idle */
  onTapCoach?: () => void;
  variant?: 'hero' | 'portrait' | 'compact' | 'mini';
  /** Keep the pixel-locked 2D face rig anchored across idle <-> speaking transitions on the coaching stage */
  useRiggedStage?: boolean;
  reducedMotion?: boolean;
  showBurgundyGlow?: boolean;
  showSideWaveforms?: boolean;
  className?: string;
}

const EXPRESSION_ASSET: Record<CoachExpression, string> = {
  idle: '/assets/coach/hero.webp',
  listening: '/assets/coach/action_lean_in.webp',
  thinking: '/assets/coach/analytical.webp',
  speaking: '/assets/coach/hero.webp',
  analytical: '/assets/coach/analytical.webp',
  straight_talk: '/assets/coach/action_point.webp',
  encouraging: '/assets/coach/action_approve.webp',
  playful: '/assets/coach/playful.webp',
  sarcastic: '/assets/coach/action_shrug.webp',
  reconnecting: '/assets/coach/action_hold_up.webp',
  completed: '/assets/coach/action_celebrate.webp',
};

/**
 * Computes natural cel-shaded SVG mouth geometry in the 480x580 speaking_base.png coordinate space.
 * Smoothly interpolates from confident smirk (closed) -> parted smile -> active speech -> emphasis
 * with subtle horizontal vowel-width modulation so syllables feel alive instead of mechanical.
 */
function buildMouthRig(openness: number, phase: number, emotion: CoachExpression) {
  const clamped = Math.max(0, Math.min(1, openness));
  // Perceptual curve so soft speech clearly moves the mouth and loud peaks stay natural
  const open = clamped < 0.04 ? 0 : Math.pow(Math.min(1, clamped * 1.45), 0.78);

  const warmCornerLift = emotion === 'encouraging' || emotion === 'playful' ? 3.5 : 0;
  const smirkLift = emotion === 'sarcastic' ? 2.5 : 0;

  if (open < 0.05) {
    // Confident closed smirk matching hero.png's approved jawline angle
    return {
      isOpen: false,
      smirkPath: `M 276 ${325 - warmCornerLift * 0.4} Q 319 ${335 + warmCornerLift * 0.5} 359 ${314 - warmCornerLift - smirkLift}`,
      cavityPath: '',
      teethPath: '',
      tonguePath: '',
    };
  }

  // Subtle horizontal vowel-width oscillation ("ah/eh" vs "oh/oo") while audibly speaking
  const vowelCycle = Math.sin(phase * 1.35) * 0.5 + 0.5; // 0..1
  const horizontalPinch = open * (2.5 + (1 - vowelCycle) * 8.5);

  const leftX = 275 + horizontalPinch;
  const leftY = 322 - warmCornerLift * 0.5;
  const rightX = 360 - horizontalPinch * 0.85;
  const rightY = 311 - warmCornerLift - smirkLift;

  const midX = (leftX + rightX) * 0.5;
  const upperMidY = 318 - open * 3.5;
  const drop = 11 + open * 30;
  const lowerMidY = upperMidY + drop;

  // Slightly asymmetric cel-shaded cartoon mouth silhouette
  const cavityPath = [
    `M ${leftX.toFixed(1)} ${leftY.toFixed(1)}`,
    `Q ${midX.toFixed(1)} ${(upperMidY + 3).toFixed(1)} ${rightX.toFixed(1)} ${rightY.toFixed(1)}`,
    `Q ${(rightX - 4).toFixed(1)} ${(lowerMidY - 2).toFixed(1)} ${(midX + 2).toFixed(1)} ${(lowerMidY + 2).toFixed(1)}`,
    `Q ${(leftX + 10).toFixed(1)} ${(lowerMidY + 4).toFixed(1)} ${leftX.toFixed(1)} ${leftY.toFixed(1)}`,
    'Z',
  ].join(' ');

  // Crisp upper teeth band tucked right under the upper lip
  const teethBottomY = upperMidY + 8.5 + Math.min(4, open * 4.5);
  const teethPath = [
    `M ${(leftX - 2).toFixed(1)} ${(leftY - 4).toFixed(1)}`,
    `L ${(rightX + 2).toFixed(1)} ${(rightY - 4).toFixed(1)}`,
    `L ${(rightX + 1).toFixed(1)} ${(teethBottomY - 4).toFixed(1)}`,
    `Q ${midX.toFixed(1)} ${(teethBottomY + 2.5).toFixed(1)} ${(leftX - 1).toFixed(1)} ${(teethBottomY + 2.5).toFixed(1)}`,
    'Z',
  ].join(' ');

  // Warm coral tongue peeking gently from the bottom when mouth opens past ~22%
  const tongueTopY = lowerMidY - 5 - Math.max(0, open - 0.2) * 10;
  const tonguePath =
    open > 0.2
      ? [
          `M ${(leftX + 12).toFixed(1)} ${(lowerMidY + 6).toFixed(1)}`,
          `Q ${(midX + 4).toFixed(1)} ${tongueTopY.toFixed(1)} ${(rightX - 8).toFixed(1)} ${(lowerMidY + 3).toFixed(1)}`,
          `L ${(rightX - 4).toFixed(1)} ${(lowerMidY + 14).toFixed(1)}`,
          `L ${(leftX + 6).toFixed(1)} ${(lowerMidY + 14).toFixed(1)}`,
          'Z',
        ].join(' ')
      : '';

  return {
    isOpen: true,
    smirkPath: '',
    cavityPath,
    teethPath,
    tonguePath,
  };
}

export const CoachAvatar: React.FC<CoachAvatarProps> = ({
  expression = 'idle',
  lifecycle = 'idle',
  isMicCapturing = false,
  audioLevel = 0,
  action = null,
  actionNonce = 0,
  onTapCoach,
  variant = 'portrait',
  useRiggedStage = false,
  reducedMotion = false,
  showBurgundyGlow = false,
  showSideWaveforms = false,
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const [prefersReducedMedia, setPrefersReducedMedia] = useState(false);
  const [blinking, setBlinking] = useState(false);
  const [speechPhase, setSpeechPhase] = useState(0);
  const phaseRef = useRef(0);

  useEffect(() => {
    preloadAllCoachSprites();
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    setPrefersReducedMedia(mq.matches);
    const handler = (e: MediaQueryListEvent) => setPrefersReducedMedia(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const motionDisabled = reducedMotion || prefersReducedMedia;

  // Natural subtle blink cadence (including occasional natural double-blinks)
  useEffect(() => {
    if (motionDisabled || variant === 'mini') return;
    let timerId: number;
    let closeId: number;
    let secondOpenId: number;
    let secondCloseId: number;

    const scheduleBlink = () => {
      const delay = 2900 + Math.random() * 2900;
      timerId = window.setTimeout(() => {
        setBlinking(true);
        closeId = window.setTimeout(() => {
          setBlinking(false);
          if (Math.random() < 0.22) {
            secondOpenId = window.setTimeout(() => {
              setBlinking(true);
              secondCloseId = window.setTimeout(() => {
                setBlinking(false);
                scheduleBlink();
              }, 110);
            }, 130);
          } else {
            scheduleBlink();
          }
        }, 125);
      }, delay);
    };
    scheduleBlink();
    return () => {
      window.clearTimeout(timerId);
      window.clearTimeout(closeId);
      window.clearTimeout(secondOpenId);
      window.clearTimeout(secondCloseId);
    };
  }, [motionDisabled, variant]);

  // Smooth syllable articulation & organic cadence sway ONLY while audibly speaking
  const isAudiblySpeaking = lifecycle === 'speaking' && audioLevel > 0.04;
  useEffect(() => {
    if (!isAudiblySpeaking || motionDisabled || variant === 'mini') return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      phaseRef.current += dt * 11.5;
      setSpeechPhase(phaseRef.current);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isAudiblySpeaking, motionDisabled, variant]);

  const resolved = resolveCoachDisplayExpression(lifecycle, expression, isMicCapturing);
  const activeAction = resolveActiveCoachAction({
    lifecycle,
    isMicCapturing,
    requestedAction: action,
    expression: resolved,
  });

  // Use the pixel-locked 2D rigged face whenever speaking, or on the coaching stage while idle
  // with no active gesture burst so idle <-> speaking <-> pause transitions have ZERO pose jump.
  const shouldRenderRiggedFace =
    variant !== 'mini' &&
    !activeAction &&
    (lifecycle === 'speaking' ||
      resolved === 'speaking' ||
      (useRiggedStage &&
        lifecycle === 'idle' &&
        resolved !== 'reconnecting' &&
        resolved !== 'completed'));

  let staticSrc = activeAction
    ? COACH_ACTIONS[activeAction].asset
    : EXPRESSION_ASSET[resolved] || '/assets/coach/hero.webp';
  if (!activeAction && variant === 'hero' && (resolved === 'idle' || resolved === 'encouraging')) {
    staticSrc = '/assets/coach/hero.webp';
  }

  // Keep the previous decoded sprite on screen until the target sprite is decoded
  // so fast transitions during onboarding or action bursts never flash blank.
  const [displayedSrc, setDisplayedSrc] = useState<string>(staticSrc);
  useEffect(() => {
    if (displayedSrc === staticSrc) return;
    if (isCoachSpriteDecoded(staticSrc)) {
      setDisplayedSrc(staticSrc);
      return;
    }
    let cancelled = false;
    void ensureCoachSpriteDecoded(staticSrc).then(() => {
      if (!cancelled) {
        setDisplayedSrc(staticSrc);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [staticSrc, displayedSrc]);

  const effectiveStaticSrc = isCoachSpriteDecoded(staticSrc) ? staticSrc : displayedSrc;

  if (variant === 'mini') {
    return (
      <div
        className={`relative w-9 h-9 rounded-full overflow-hidden bg-[#1E1E24] border border-[#32323A] shrink-0 flex items-end justify-center ${className}`}
      >
        <img
          src={EXPRESSION_ASSET[resolved] || '/assets/coach/hero.webp'}
          alt="Rizz Voice AI Coach"
          loading="eager"
          decoding="sync"
          referrerPolicy="no-referrer"
          className="w-full h-full object-contain object-bottom scale-110"
        />
      </div>
    );
  }

  const hasCustomHeight = /\b(?:sm:|md:|lg:)?h-/.test(className);
  const hasCustomWidth = /\b(?:sm:|md:|lg:)?(?:max-w-|w-)/.test(className);
  const hasCustomMarginX = /\bmx-/.test(className);

  const defaultHeightClass =
    variant === 'compact'
      ? 'h-[96px]'
      : variant === 'hero'
        ? 'h-[230px] sm:h-[268px]'
        : 'h-[195px] sm:h-[225px]';

  const defaultWidthClass =
    variant === 'compact'
      ? 'w-[96px] shrink-0'
      : variant === 'hero'
        ? 'w-full max-w-[300px]'
        : 'w-full max-w-[260px]';

  const defaultMarginClass = variant === 'compact' ? 'mx-0' : 'mx-auto';

  const sizeClass = [
    hasCustomHeight ? '' : defaultHeightClass,
    hasCustomWidth ? '' : defaultWidthClass,
    hasCustomMarginX ? '' : defaultMarginClass,
  ]
    .filter(Boolean)
    .join(' ');

  // Restrained, continuous compositor-only transforms + dedicated action gesture keyframes
  const animClass = motionDisabled
    ? ''
    : lifecycle === 'speaking'
      ? ''
      : activeAction
        ? COACH_ACTIONS[activeAction].animationClass
        : lifecycle === 'listening' && isMicCapturing
          ? 'coach-anim-lean'
          : lifecycle === 'processing'
            ? 'coach-anim-think'
            : 'coach-anim-breathe';

  const effectiveAudio = motionDisabled ? (isAudiblySpeaking ? 0.35 : 0) : audioLevel;
  const emphasisBoost = Math.max(0, effectiveAudio - 0.34);
  const speakScale =
    !motionDisabled && lifecycle === 'speaking'
      ? 1 + effectiveAudio * 0.02 + emphasisBoost * 0.018
      : 1;
  const speakTilt =
    !motionDisabled && isAudiblySpeaking
      ? Math.sin(speechPhase * 0.34) * (0.65 + effectiveAudio * 0.85) +
        Math.cos(speechPhase * 0.78) * emphasisBoost * 1.4
      : 0;
  const speakLift =
    !motionDisabled && lifecycle === 'speaking'
      ? -(effectiveAudio * 3.6 + Math.sin(speechPhase * 0.65) * effectiveAudio * 1.4)
      : 0;
  const speakShiftX =
    !motionDisabled && isAudiblySpeaking
      ? Math.sin(speechPhase * 0.24) * (1.2 + effectiveAudio * 1.8)
      : 0;

  const mouth = buildMouthRig(
    lifecycle === 'speaking' ? effectiveAudio : 0,
    speechPhase,
    resolved
  );
  const rayOpacity =
    lifecycle === 'speaking' && effectiveAudio > 0.05
      ? Math.min(0.95, 0.25 + effectiveAudio * 1.15)
      : 0;
  const rayScale = 0.88 + effectiveAudio * 0.16;
  const motionKey =
    activeAction && effectiveStaticSrc === staticSrc ? `${activeAction}-${actionNonce}` : 'base';

  const stageContent = (
    <>
      {showBurgundyGlow && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-2 top-0 rounded-full blur-3xl opacity-80"
          style={{
            background:
              'radial-gradient(circle at 50% 48%, rgba(168, 28, 36, 0.42) 0%, rgba(92, 17, 22, 0.2) 45%, rgba(17, 17, 19, 0) 74%)',
          }}
        />
      )}

      {showSideWaveforms && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[-24px] top-1/2 -translate-y-1/2 flex items-center justify-between opacity-75"
        >
          <div className="flex items-center gap-[4px]">
            {[10, 18, 30, 44, 62, 40, 26].map((h, i) => (
              <span
                key={`l-${i}`}
                className="w-[3.5px] rounded-full bg-[#E53935]/65"
                style={{ height: `${h}px` }}
              />
            ))}
          </div>
          <div className="flex items-center gap-[4px]">
            {[26, 40, 62, 44, 30, 18, 10].map((h, i) => (
              <span
                key={`r-${i}`}
                className="w-[3.5px] rounded-full bg-[#E53935]/65"
                style={{ height: `${h}px` }}
              />
            ))}
          </div>
        </div>
      )}

      <div
        key={motionKey}
        className={`relative z-10 w-full h-full flex items-end justify-center ${animClass}`}
        style={{
          transform:
            lifecycle === 'speaking'
              ? `translate3d(${speakShiftX.toFixed(1)}px, ${speakLift.toFixed(1)}px, 0) rotate(${speakTilt.toFixed(2)}deg) scale(${speakScale.toFixed(3)})`
              : !shouldRenderRiggedFace && blinking
                ? 'scaleY(0.992)'
                : undefined,
          transformOrigin: '50% 92%',
          transition: lifecycle === 'speaking' ? 'transform 65ms linear' : 'transform 160ms ease-out',
        }}
      >
        {shouldRenderRiggedFace ? (
          <div className="relative h-full aspect-[480/580] max-w-full flex items-end justify-center">
            <img
              src="/assets/coach/speaking_base.webp"
              alt={`Rizz Voice AI coach (${lifecycle === 'speaking' ? 'speaking' : resolved.replace('_', ' ')})`}
              loading="eager"
              decoding="sync"
              fetchPriority="high"
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain object-bottom drop-shadow-[0_12px_28px_rgba(0,0,0,0.65)]"
            />
            <svg
              viewBox="0 0 480 580"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 w-full h-full overflow-visible"
            >
              {/* Pixel-locked eyelid blink layer matching hero.png skin tone and bold black ink */}
              {blinking && (
                <g>
                  <path
                    d="M 205 268 Q 249 258 290 258 L 289 294 Q 248 308 212 296 Z"
                    fill="#FEB275"
                  />
                  <path
                    d="M 207 282 Q 248 292 288 274"
                    fill="none"
                    stroke="#0A0808"
                    strokeWidth="6.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 315 244 Q 342 225 366 226 L 368 265 Q 344 277 320 266 Z"
                    fill="#FEB275"
                  />
                  <path
                    d="M 318 256 Q 344 261 366 244"
                    fill="none"
                    stroke="#0A0808"
                    strokeWidth="6.2"
                    strokeLinecap="round"
                  />
                </g>
              )}

              {/* Pixel-locked cel-shaded lip-sync mouth rig */}
              {mouth.isOpen ? (
                <g>
                  <defs>
                    <clipPath id={`mouth-clip-${uid}`}>
                      <path d={mouth.cavityPath} />
                    </clipPath>
                  </defs>
                  {/* Deep dark interior */}
                  <path d={mouth.cavityPath} fill="#230A0F" />
                  <g clipPath={`url(#mouth-clip-${uid})`}>
                    {/* Crisp upper teeth row */}
                    <path d={mouth.teethPath} fill="#FFFFFF" />
                    <path
                      d={mouth.teethPath}
                      fill="none"
                      stroke="#0A0808"
                      strokeWidth="2.4"
                      strokeLinejoin="round"
                    />
                    {/* Warm cel-shaded tongue */}
                    {mouth.tonguePath && (
                      <path
                        d={mouth.tonguePath}
                        fill="#E5484D"
                        stroke="#8B1E24"
                        strokeWidth="2.2"
                      />
                    )}
                  </g>
                  {/* Bold outer ink outline matching character sheet */}
                  <path
                    d={mouth.cavityPath}
                    fill="none"
                    stroke="#0A0808"
                    strokeWidth="5.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              ) : (
                <path
                  d={mouth.smirkPath}
                  fill="none"
                  stroke="#0A0808"
                  strokeWidth="5.4"
                  strokeLinecap="round"
                />
              )}

              {/* Dynamic crimson comic voice rays that react only to real speech amplitude */}
              {rayOpacity > 0.01 && (
                <g
                  opacity={rayOpacity.toFixed(2)}
                  style={{
                    transform: `scale(${rayScale.toFixed(3)})`,
                    transformOrigin: '405px 286px',
                    transition: 'opacity 75ms linear, transform 75ms linear',
                  }}
                >
                  <polygon points="407,263 451,223 460,240 412,272" fill="#E53935" />
                  <polygon points="413,286 462,275 462,296 413,296" fill="#E53935" />
                  <polygon points="410,308 457,325 449,344 405,318" fill="#E53935" />
                </g>
              )}
            </svg>
          </div>
        ) : (
          <img
            src={effectiveStaticSrc}
            alt={`Rizz Voice AI coach (${activeAction ? COACH_ACTIONS[activeAction].label : resolved.replace('_', ' ')})`}
            loading="eager"
            decoding="sync"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            className="max-h-full max-w-full object-contain object-bottom drop-shadow-[0_12px_28px_rgba(0,0,0,0.65)]"
          />
        )}
      </div>
    </>
  );

  if (onTapCoach && lifecycle === 'idle') {
    return (
      <button
        type="button"
        onClick={onTapCoach}
        aria-label="React with Rizz Voice AI Coach"
        className={`relative flex items-end justify-center select-none cursor-pointer bg-transparent border-0 p-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#E53935] rounded-2xl ${sizeClass} ${className}`}
        data-coach-expression={resolved}
        data-coach-lifecycle={lifecycle}
        data-coach-action={activeAction ?? 'none'}
        data-mouth-open={mouth.isOpen ? 'true' : 'false'}
        data-rigged-speaking={shouldRenderRiggedFace ? 'true' : 'false'}
      >
        {stageContent}
      </button>
    );
  }

  return (
    <div
      className={`relative flex items-end justify-center select-none ${sizeClass} ${className}`}
      data-coach-expression={resolved}
      data-coach-lifecycle={lifecycle}
      data-coach-action={activeAction ?? 'none'}
      data-mouth-open={mouth.isOpen ? 'true' : 'false'}
      data-rigged-speaking={shouldRenderRiggedFace ? 'true' : 'false'}
    >
      {stageContent}
    </div>
  );
};
