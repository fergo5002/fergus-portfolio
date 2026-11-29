/**
 * What the boot draws with the beam, one frame at a time.
 *
 * Since 2026-11-29 that is one thing: **the line**. The tube strikes as a dot
 * in the middle of the glass and the line snaps out to the edges of the page
 * column, which is the line the page then opens out of. It is written into the
 * phosphor through `lib/beam.ts`, so when the beam stops the line is still
 * there for a moment, fading behind the opening page the way a real tube's
 * does. (Until then the beam also traced the site's mark and held it; that
 * went with the BIOS.)
 *
 * The tube reads one polyline a frame and clears it once drawn, and it can draw
 * less often than the frame clock ticks (30fps on a phone, twice a second on a
 * starved one). So the writer never overwrites a path the tube has not taken:
 * it waits a frame. Pure over its inputs, so `lib/boot-beam.test.ts` can run a
 * whole boot against a simulated tube.
 */

import { BEAM_FOLD, beamHoldGain } from "./beam";
import type { BeamPoint } from "./beam";
import type { BootSnapshot } from "./boot";

export type Box = { left: number; top: number; width: number; height: number };

export type BeamWriter = {
  /** When the line was last written, on the frame clock. */
  readonly last: number;
  /** The frame clock at the previous call. */
  readonly at: number;
};

export const BEAM_WRITER: BeamWriter = { last: -1, at: -1 };

export type BeamEnv = {
  /** The frame clock, in milliseconds. */
  readonly now: number;
  /** The page column the line widens to, in CSS pixels. */
  readonly screen: Box;
  readonly vw: number;
  readonly vh: number;
  /** What the tube has not taken yet (`readBeam`). */
  readonly pending: readonly BeamPoint[];
};

export type BeamStep = { writer: BeamWriter; pts: BeamPoint[] | null; gain: number };

/** A visit after a long gap tops the line up to its level and no further. */
const MAX_PERIOD_MS = 1000;

/** The two ends of the boot's line at `line` (0..1), in CSS pixels across the viewport. */
export function bootLineEnds(line: number, screen: Box): { left: number; right: number } {
  const centre = screen.left + screen.width / 2;
  const half = (screen.width / 2) * Math.min(1, Math.max(0, line));
  return { left: centre - half, right: centre + half };
}

export function writeBootBeam(w: BeamWriter, snap: BootSnapshot, env: BeamEnv): BeamStep {
  const idle: BeamStep = { writer: { ...w, at: env.now }, pts: null, gain: 0 };
  // Nothing before the strike, nothing once the page has it, and nothing while
  // the line is still a dot: a zero-length path has no length to light.
  if (snap.phase !== "line" || snap.line <= 0) return idle;
  // A path the tube has not drawn is never overwritten.
  if (env.pending.length > 0) return idle;
  const { left, right } = bootLineEnds(snap.line, env.screen);
  const y = 0.5;
  const since = Math.min(MAX_PERIOD_MS, env.now - (w.last >= 0 ? w.last : w.at >= 0 ? w.at : env.now));
  return {
    writer: { last: env.now, at: env.now },
    pts: [{ x: left / env.vw, y }, { x: right / env.vw, y }],
    gain: beamHoldGain(since, BEAM_FOLD),
  };
}
