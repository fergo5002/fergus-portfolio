/**
 * When the tube is starving the page, kept pure so it can be tested.
 *
 * Measured on 2026-11-28 in a two-core machine with no graphics card: the
 * full-screen shader drew three to five frames a second, each one a long task,
 * and nothing else got a turn. Timers arrived four to eight seconds late, a
 * three-second hold took eleven, and the terminal took six seconds to open.
 * The existing cheap path (after ninety slow frames, the phone shader) took
 * over twenty seconds to arrive at that rate and did not change the cost
 * enough to matter.
 *
 * So a second, blunter step, taken only on evidence. A slow page is not proof
 * the tube is why: a heavy route change or a game can stall the frames of a
 * machine that draws the tube easily. So the tube is put on trial. After eight
 * slow frames in a row it stops drawing for a second and watches. If the
 * frames come back quick while it is not drawing, it was the cause, and it
 * steps down for the life of the page: a quarter of the pixels, two draws a
 * second. If they stay slow, it was not, and it goes back to drawing and does
 * not ask again for ten seconds.
 */
export const SLOW_GAP_MS = 100;
export const SLOW_RUN = 8;
/** How long the tube stops drawing to see whether the page recovers without it. */
export const TRIAL_MS = 1000;
/** Frames at the start of a trial that still carry the last draw's cost. */
export const TRIAL_SKIP = 2;
/** After an acquittal, how long before the tube may be tried again. */
export const RETRIAL_MS = 10_000;
/** How often a starved tube draws, and the share of its pixel ratio it keeps. */
export const STARVED_FRAME_MS = 500;
export const STARVED_DPR = 0.5;

export type TubeLoad =
  | { mode: "watching"; run: number; notBefore: number }
  | { mode: "trial"; since: number; frames: number; slow: number }
  | { mode: "starved" };

export const WATCHING: TubeLoad = { mode: "watching", run: 0, notBefore: 0 };

/**
 * One frame of the page's clock. `gapMs` is the time since the previous frame,
 * whether or not the tube drew in it; `now` is the frame's time; `uptimeMs`
 * keeps the first second, which is all set-up, out of it.
 */
export function tubeLoad(state: TubeLoad, gapMs: number, now: number, uptimeMs: number): TubeLoad {
  if (state.mode === "starved") return state;
  const slow = gapMs >= SLOW_GAP_MS;

  if (state.mode === "watching") {
    if (uptimeMs <= 1000 || now < state.notBefore) return state.run === 0 ? state : { ...state, run: 0 };
    const run = slow ? state.run + 1 : 0;
    if (run >= SLOW_RUN) return { mode: "trial", since: now, frames: 0, slow: 0 };
    return { ...state, run };
  }

  // On trial: the tube is not drawing. Count what the page does without it.
  const frames = state.frames + 1;
  const counted = frames > TRIAL_SKIP;
  const next = { ...state, frames, slow: state.slow + (counted && slow ? 1 : 0) };
  if (now - state.since < TRIAL_MS) return next;
  const judged = frames - TRIAL_SKIP;
  // Guilty only if the page clearly recovered: enough frames to judge by, and
  // fewer than one in four of them slow.
  const recovered = judged >= 6 && next.slow * 4 < judged;
  return recovered ? { mode: "starved" } : { mode: "watching", run: 0, notBefore: now + RETRIAL_MS };
}

/** Whether the tube should draw this frame at all. */
export function tubeDraws(state: TubeLoad): boolean {
  return state.mode !== "trial";
}
