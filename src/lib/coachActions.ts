import type { CoachExpression, SessionLifecycleState } from '../types';

export type CoachActionId =
  | 'point'
  | 'lean_in'
  | 'approve'
  | 'hold_up'
  | 'shrug'
  | 'celebrate';

export interface CoachActionDefinition {
  id: CoachActionId;
  label: string;
  asset: string;
  animationClass: string;
  durationMs: number;
}

/** Full generated 6-pose coach action sheet stored locally */
export const COACH_ACTION_SHEET_ASSET = '/assets/coach/action_sheet.jpg';

/** Individual transparent, bottom-anchored optimized WebP sprites sliced from the action sheet */
export const COACH_ACTIONS: Record<CoachActionId, CoachActionDefinition> = {
  point: {
    id: 'point',
    label: 'Emphasizing a point',
    asset: '/assets/coach/action_point.webp',
    animationClass: 'coach-anim-point',
    durationMs: 1850,
  },
  lean_in: {
    id: 'lean_in',
    label: 'Leaning in to listen',
    asset: '/assets/coach/action_lean_in.webp',
    animationClass: 'coach-anim-lean',
    durationMs: 2100,
  },
  approve: {
    id: 'approve',
    label: 'Approving nod',
    asset: '/assets/coach/action_approve.webp',
    animationClass: 'coach-anim-approve',
    durationMs: 1850,
  },
  hold_up: {
    id: 'hold_up',
    label: 'Pause and pace check',
    asset: '/assets/coach/action_hold_up.webp',
    animationClass: 'coach-anim-holdup',
    durationMs: 1800,
  },
  shrug: {
    id: 'shrug',
    label: 'Candid shrug',
    asset: '/assets/coach/action_shrug.webp',
    animationClass: 'coach-anim-shrug',
    durationMs: 1850,
  },
  celebrate: {
    id: 'celebrate',
    label: 'Fist bump celebration',
    asset: '/assets/coach/action_celebrate.webp',
    animationClass: 'coach-anim-celebrate',
    durationMs: 2000,
  },
};

export const COACH_ACTION_ASSETS: string[] = [
  '/assets/coach/hero.webp',
  '/assets/coach/speaking_base.webp',
  '/assets/coach/analytical.webp',
  '/assets/coach/playful.webp',
  ...Object.values(COACH_ACTIONS).map((item) => item.asset),
];

const decodedSprites = new Set<string>();
const spriteLoadPromises = new Map<string, Promise<void>>();
let startedGlobalPreload = false;

export function isCoachSpriteDecoded(src: string): boolean {
  return decodedSprites.has(src);
}

export function ensureCoachSpriteDecoded(src: string): Promise<void> {
  if (typeof window === 'undefined' || decodedSprites.has(src)) {
    return Promise.resolve();
  }
  const existing = spriteLoadPromises.get(src);
  if (existing) return existing;

  const promise = new Promise<void>((resolve) => {
    const img = new window.Image();
    img.decoding = 'async';
    img.src = src;
    const markReady = () => {
      decodedSprites.add(src);
      resolve();
    };
    if (typeof img.decode === 'function') {
      img.decode().then(markReady).catch(() => {
        if (img.complete) {
          markReady();
        } else {
          img.onload = markReady;
          img.onerror = () => resolve();
        }
      });
    } else {
      img.onload = markReady;
      img.onerror = () => resolve();
    }
  });

  spriteLoadPromises.set(src, promise);
  return promise;
}

export function preloadAllCoachSprites(): void {
  if (startedGlobalPreload || typeof window === 'undefined') return;
  startedGlobalPreload = true;
  for (const src of COACH_ACTION_ASSETS) {
    void ensureCoachSpriteDecoded(src);
  }
}

const HOLD_UP_CUE_RE =
  /\b(hold on|slow down|pause|boundary|boundaries|wait|don't rush|back off|too fast|pressure|careful|red flag|stop pushing)\b/i;

const CELEBRATE_CUE_RE =
  /\b(nailed it|crushed it|great job|well played|spot on|solid move|smooth|love that energy|proud of you)\b/i;

const SHRUG_CUE_RE =
  /\b(fair enough|honestly|plot twist|let's be real|no big deal|shrug|move on|their loss|not your person)\b/i;

const INTERACTIVE_IDLE_CYCLE: CoachActionId[] = ['point', 'approve', 'shrug', 'celebrate'];

/**
 * Pure choreography selector that chooses a natural physical gesture action
 * based on coach expression, conversational cues, and turn cadence.
 */
export function selectCoachActionForTurn(params: {
  expression: CoachExpression;
  reply?: string;
  exampleLine?: string;
  isPracticeFeedback?: boolean;
  turnIndex?: number;
}): CoachActionId {
  const text = (params.reply ?? '').trim();
  const idx = Math.max(0, params.turnIndex ?? 0);

  if (params.expression === 'completed') {
    return 'celebrate';
  }
  if (params.expression === 'reconnecting') {
    return 'hold_up';
  }
  if (params.expression === 'listening') {
    return 'lean_in';
  }
  if (HOLD_UP_CUE_RE.test(text)) {
    return 'hold_up';
  }
  if (CELEBRATE_CUE_RE.test(text)) {
    return 'celebrate';
  }
  if (params.expression === 'sarcastic' || SHRUG_CUE_RE.test(text)) {
    return 'shrug';
  }
  if (params.expression === 'encouraging') {
    return idx % 3 === 2 ? 'celebrate' : 'approve';
  }
  if (params.expression === 'playful') {
    return idx % 2 === 0 ? 'point' : 'shrug';
  }
  if (params.isPracticeFeedback) {
    return params.exampleLine ? 'point' : 'approve';
  }
  if (params.expression === 'analytical') {
    return idx % 2 === 0 ? 'lean_in' : 'hold_up';
  }
  if (params.exampleLine && params.exampleLine.trim().length > 0) {
    return 'point';
  }
  return idx % 2 === 0 ? 'point' : 'approve';
}

/**
 * Returns the next interactive greeting/reaction action when the user taps the coach while idle.
 */
export function getNextInteractiveAction(step: number): CoachActionId {
  const safeIndex = Math.abs(Math.floor(step)) % INTERACTIVE_IDLE_CYCLE.length;
  return INTERACTIVE_IDLE_CYCLE[safeIndex];
}

/**
 * Resolves whether a physical action gesture should take over the stage right now.
 * Strictly preserves pixel-locked lip-sync while audibly speaking and honors listening capture.
 */
export function resolveActiveCoachAction(params: {
  lifecycle: SessionLifecycleState;
  isMicCapturing: boolean;
  requestedAction?: CoachActionId | null;
  expression: CoachExpression;
}): CoachActionId | null {
  if (params.lifecycle === 'speaking') {
    return null;
  }
  if (params.lifecycle === 'listening' && params.isMicCapturing) {
    return 'lean_in';
  }
  if (params.lifecycle === 'reconnecting') {
    return 'hold_up';
  }
  if (params.requestedAction) {
    return params.requestedAction;
  }
  if (params.expression === 'completed') {
    return 'celebrate';
  }
  return null;
}
