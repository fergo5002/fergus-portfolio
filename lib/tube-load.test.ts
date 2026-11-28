import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STARVED_DPR, STARVED_FRAME_MS, STARVED_RUN, isStarved, slowRun } from "./tube-load";

const feed = (gaps: number[], uptime = 5000) => gaps.reduce((run, gap) => slowRun(run, gap, uptime), 0);

describe("a tube that is starving the page", () => {
  it("is caught after eight slow draws in a row", () => {
    expect(isStarved(feed(Array(STARVED_RUN - 1).fill(250)))).toBe(false);
    expect(isStarved(feed(Array(STARVED_RUN).fill(250)))).toBe(true);
  });

  it("is not a healthy tube with one long pause, however long", () => {
    expect(isStarved(feed([16, 16, 4000, 16, 16, 900, 16]))).toBe(false);
  });

  it("is not a tube at thirty frames a second, which is a phone's normal rate", () => {
    expect(isStarved(feed(Array(600).fill(34)))).toBe(false);
  });

  it("starts counting again after any quick frame", () => {
    expect(feed([250, 250, 250, 16, 250])).toBe(1);
  });

  it("ignores the first second, which is set-up", () => {
    expect(feed(Array(20).fill(300), 800)).toBe(0);
  });

  it("gives the thread back: at most two draws a second, a quarter of the pixels", () => {
    expect(STARVED_FRAME_MS).toBeGreaterThanOrEqual(500);
    expect(STARVED_DPR * STARVED_DPR).toBeLessThanOrEqual(0.25);
  });
});

describe("PhosphorScreen acts on it", () => {
  const src = readFileSync(join(process.cwd(), "components", "system", "PhosphorScreen.tsx"), "utf8");
  it("counts the gap between draws and steps down once", () => {
    expect(src).toMatch(/slow = slowRun\(slow, gap, f\.uptimeMs\)/);
    expect(src).toMatch(/if \(!starved && isStarved\(slow\)\)/);
  });
  it("steps down by resolution and by rate, on the phone shader", () => {
    expect(src).toMatch(/renderer\.dpr = Math\.min\(targetDpr, STARVED_DPR\)/);
    expect(src).toMatch(/minFrameMs = STARVED_FRAME_MS/);
  });
});
