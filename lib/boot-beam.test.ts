import { describe, it, expect } from "vitest";
import { BOOT, bootFloorMs, bootTimeline } from "./boot";
import { BEAM_FOLD, MAX_BEAM_POINTS, beamHoldGain } from "./beam";
import type { BeamPoint } from "./beam";
import { BEAM_WRITER, bootLineEnds, writeBootBeam } from "./boot-beam";
import type { BeamWriter, Box } from "./boot-beam";

const VW = 1440;
const VH = 900;
const SCREEN: Box = { left: 200, top: 0, width: 1040, height: 3200 };

type Deposit = { pts: BeamPoint[]; gain: number; phase: string; at: number };

/**
 * One boot, frame by frame, with a tube that takes the pending path every
 * `tubeEvery` frames. The order inside a frame is the real one: PhosphorScreen
 * subscribed to the frame clock first, so the tube draws (and takes what was
 * written last frame) before BootSequence writes this frame's path.
 */
function simulate(fps = 60, tubeEvery = 1, startAt = 0) {
  let writer: BeamWriter = BEAM_WRITER;
  let pending: BeamPoint[] = [];
  let pendingGain = 0;
  let pendingPhase = "";
  const deposits: Deposit[] = [];
  const dt = 1000 / fps;
  let n = 0;
  for (let e = startAt; e <= bootFloorMs(BOOT) + 3 * dt; e += dt, n++) {
    if (n % tubeEvery === 0 && pending.length) {
      deposits.push({ pts: pending, gain: pendingGain, phase: pendingPhase, at: e });
      pending = [];
    }
    const snap = bootTimeline(BOOT, e);
    const out = writeBootBeam(writer, snap, { now: e, screen: SCREEN, vw: VW, vh: VH, pending });
    writer = out.writer;
    if (out.pts) {
      pending = out.pts;
      pendingGain = out.gain;
      pendingPhase = snap.phase;
    }
  }
  return { deposits, writer };
}

describe("the line's two ends", () => {
  it("is a dot in the middle of the page column at 0 and the whole column at 1", () => {
    expect(bootLineEnds(0, SCREEN)).toEqual({ left: 720, right: 720 });
    expect(bootLineEnds(1, SCREEN)).toEqual({ left: 200, right: 1240 });
    expect(bootLineEnds(0.5, SCREEN)).toEqual({ left: 460, right: 980 });
  });

  it("never leaves the column, whatever it is handed", () => {
    expect(bootLineEnds(7, SCREEN)).toEqual({ left: 200, right: 1240 });
    expect(bootLineEnds(-1, SCREEN)).toEqual({ left: 720, right: 720 });
  });
});

describe.each([
  ["60fps tube", 60, 1],
  ["30fps tube", 60, 2],
  ["144Hz", 144, 1],
  // Software WebGL in headless Chromium, or a busy phone: a handful of frames
  // for the whole boot.
  ["starved at 12fps", 12, 1],
] as const)("the boot's beam (%s)", (_name, fps, tubeEvery) => {
  const { deposits } = simulate(fps, tubeEvery);

  it("draws nothing before the strike", () => {
    expect(deposits.length).toBeGreaterThanOrEqual(1);
    expect(deposits.every((d) => d.at > BOOT.strikeMs)).toBe(true);
  });

  it("never hands the tube more points than it reads", () => {
    for (const d of deposits) expect(d.pts.length).toBeLessThanOrEqual(MAX_BEAM_POINTS);
  });

  it("draws one horizontal line through the middle of the glass, only ever wider", () => {
    let prevWidth = 0;
    for (const d of deposits) {
      expect(d.pts).toHaveLength(2);
      expect(d.pts[0].y).toBe(0.5);
      expect(d.pts[1].y).toBe(0.5);
      // Centred on the page column, not the viewport: the page opens out of it.
      expect(((d.pts[0].x + d.pts[1].x) / 2) * VW).toBeCloseTo(SCREEN.left + SCREEN.width / 2, 6);
      const width = (d.pts[1].x - d.pts[0].x) * VW;
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThanOrEqual(SCREEN.width + 1e-6);
      expect(width).toBeGreaterThanOrEqual(prevWidth);
      prevWidth = width;
    }
  });

  it("tops the line up by what the phosphor lost since the last visit, aiming past the clamp", () => {
    // The line a tube leaves is the brightest thing it shows. Sized from the
    // time between writes, so it is the same light at 30 and 144 frames a second.
    // From the third deposit: the first write is not yet in step with the
    // tube, so the second can be sized from a shorter wait than it then gets.
    for (let i = 2; i < deposits.length; i++) {
      const period = deposits[i].at - deposits[i - 1].at;
      expect(deposits[i].gain).toBeCloseTo(beamHoldGain(period, BEAM_FOLD), 9);
    }
  });

  it("stops drawing once the page has it", () => {
    expect(deposits.every((d) => d.phase === "line")).toBe(true);
  });
});

describe("a tube that has not taken the last path", () => {
  const env = { screen: SCREEN, vw: VW, vh: VH };
  const mid = BOOT.strikeMs + BOOT.lineMs / 2;

  it("waits rather than overwrite it", () => {
    const stale = [{ x: 0.1, y: 0.1 }];
    const out = writeBootBeam(BEAM_WRITER, bootTimeline(BOOT, mid), { ...env, now: mid, pending: stale });
    expect(out.pts).toBeNull();
    expect(out.writer.last).toBe(-1);
    const free = writeBootBeam(BEAM_WRITER, bootTimeline(BOOT, mid), { ...env, now: mid, pending: [] });
    expect(free.pts).not.toBeNull();
  });

  it("writes nothing while the tube is off, and nothing once the boot is done", () => {
    for (const e of [0, BOOT.strikeMs - 1, bootFloorMs(BOOT), bootFloorMs(BOOT) + 5000]) {
      expect(writeBootBeam(BEAM_WRITER, bootTimeline(BOOT, e), { ...env, now: e, pending: [] }).pts).toBeNull();
    }
  });
});
