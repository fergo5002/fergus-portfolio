import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  RETRIAL_MS,
  SLOW_RUN,
  STARVED_DPR,
  STARVED_FRAME_MS,
  WATCHING,
  tubeDraws,
  tubeLoad,
  type TubeLoad,
} from "./tube-load";

/** Feeds frame gaps through the rule from a running clock, well past set-up. */
function run(gaps: number[], start: TubeLoad = WATCHING, t0 = 5000) {
  let state = start;
  let now = t0;
  const modes: string[] = [];
  for (const gap of gaps) {
    now += gap;
    state = tubeLoad(state, gap, now, now);
    modes.push(state.mode);
  }
  return { state, now, modes };
}

const slowFrames = (n: number, gap = 250) => Array<number>(n).fill(gap);
const quickFrames = (n: number, gap = 17) => Array<number>(n).fill(gap);

describe("putting the tube on trial", () => {
  it("starts after eight slow frames in a row, and not before", () => {
    expect(run(slowFrames(SLOW_RUN - 1)).state.mode).toBe("watching");
    expect(run(slowFrames(SLOW_RUN)).state.mode).toBe("trial");
  });

  it("stops the tube drawing for the length of the trial", () => {
    expect(tubeDraws(run(slowFrames(SLOW_RUN)).state)).toBe(false);
    expect(tubeDraws(WATCHING)).toBe(true);
    expect(tubeDraws({ mode: "starved" })).toBe(true);
  });

  it("finds it guilty when the page runs quick without it", () => {
    // A machine with no graphics card: 250 ms a frame while it draws, 17 ms once it stops.
    const { state } = run([...slowFrames(SLOW_RUN), ...quickFrames(70)]);
    expect(state.mode).toBe("starved");
  });

  it("acquits it when the page stays slow without it", () => {
    // A heavy route change on a phone that draws the tube easily: the stall
    // goes on whether the tube draws or not.
    const { state } = run([...slowFrames(SLOW_RUN), ...slowFrames(6)]);
    expect(state.mode).toBe("watching");
  });

  it("does not ask again for ten seconds after an acquittal", () => {
    const first = run([...slowFrames(SLOW_RUN), ...slowFrames(6)]);
    const again = run(slowFrames(20), first.state, first.now);
    expect(again.modes).not.toContain("trial");
    const later = run(slowFrames(SLOW_RUN), again.state, first.now + RETRIAL_MS + 1);
    expect(later.state.mode).toBe("trial");
  });

  it("does not convict on too few frames to judge by", () => {
    // Two frames that still carry the last draw, then one long stall to the end.
    const { state } = run([...slowFrames(SLOW_RUN), 17, 17, 17, 1200]);
    expect(state.mode).toBe("watching");
  });
});

describe("what never reaches a trial", () => {
  it("one long pause, however long", () => {
    expect(run([16, 16, 4000, 16, 16, 900, 16]).modes).not.toContain("trial");
  });

  it("thirty frames a second, which is a phone's normal rate", () => {
    expect(run(Array<number>(600).fill(34)).modes).not.toContain("trial");
  });

  it("the first second, which is set-up", () => {
    let state = WATCHING;
    for (let i = 0; i < 20; i++) state = tubeLoad(state, 300, 100 + i * 40, 100 + i * 40);
    expect(state.mode).toBe("watching");
  });
});

describe("a starved tube", () => {
  it("stays starved", () => {
    expect(run(quickFrames(500), { mode: "starved" }).state.mode).toBe("starved");
  });

  it("gives the thread back: at most two draws a second, a quarter of the pixels", () => {
    expect(STARVED_FRAME_MS).toBeGreaterThanOrEqual(500);
    expect(STARVED_DPR * STARVED_DPR).toBeLessThanOrEqual(0.25);
  });
});

describe("PhosphorScreen acts on it", () => {
  const src = readFileSync(join(process.cwd(), "components", "system", "PhosphorScreen.tsx"), "utf8");

  it("judges by the page's frames, counted whether or not the tube drew", () => {
    expect(src).toMatch(/load = tubeLoad\(load, time - lastTick, time, f\.uptimeMs\)/);
    expect(src).toMatch(/if \(!tubeDraws\(load\)\) return;/);
  });

  it("steps down by a share of its own pixel ratio, and by rate", () => {
    expect(src).toMatch(/renderer\.dpr = targetDpr \* STARVED_DPR/);
    expect(src).toMatch(/minFrameMs = STARVED_FRAME_MS/);
  });

  it("remembers the verdict when the renderer is rebuilt", () => {
    expect(src).toMatch(/^let convicted = false;/m);
    expect(src).toMatch(/convicted = true;/);
  });

  it("decays for the time that really passed between starved draws", () => {
    expect(src).toMatch(/Math\.min\(Math\.max\(64, minFrameMs \+ 64\), gap\)/);
  });
});
