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
 * So a second, blunter step: when eight draws in a row each come a tenth of a
 * second or more after the last, the tube is the reason the page is slow. It
 * then draws a quarter of the pixels, twice a second, and gives the main
 * thread back. Eight in a row, not eight in total, so one long pause (a
 * garbage collection, a tab coming back) never trips it.
 */
export const STARVED_GAP_MS = 100;
export const STARVED_RUN = 8;
/** How often a starved tube draws, and at what share of a CSS pixel. */
export const STARVED_FRAME_MS = 500;
export const STARVED_DPR = 0.5;

/** The run of slow draws after this one. `uptimeMs` keeps the first second, which is all set-up, out of it. */
export function slowRun(run: number, gapMs: number, uptimeMs: number): number {
  if (uptimeMs <= 1000) return 0;
  return gapMs >= STARVED_GAP_MS ? run + 1 : 0;
}

export function isStarved(run: number): boolean {
  return run >= STARVED_RUN;
}
