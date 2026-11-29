import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dockSettle, dockPhaseFor } from "./dock";

describe("the terminal window's phase", () => {
  it("grows out of the handle when the shell opens", () => {
    expect(dockPhaseFor("closed", true, false)).toBe("opening");
  });

  it("shrinks back into the handle when the shell closes", () => {
    expect(dockPhaseFor("open", false, false)).toBe("closing");
    expect(dockPhaseFor("opening", false, false)).toBe("closing");
  });

  it("turns round mid-shrink when the shell opens again", () => {
    expect(dockPhaseFor("closing", true, false)).toBe("opening");
  });

  it("leaves a phase that already agrees with the shell alone", () => {
    expect(dockPhaseFor("open", true, false)).toBe("open");
    expect(dockPhaseFor("opening", true, false)).toBe("opening");
    expect(dockPhaseFor("closed", false, false)).toBe("closed");
    expect(dockPhaseFor("closing", false, false)).toBe("closing");
  });

  it("never animates for someone who asked for less motion", () => {
    expect(dockPhaseFor("closed", true, true)).toBe("open");
    expect(dockPhaseFor("open", false, true)).toBe("closed");
    expect(dockPhaseFor("closing", true, true)).toBe("open");
    expect(dockPhaseFor("opening", false, true)).toBe("closed");
  });
});

/**
 * 2026-11-28. The animation's end and the 700 ms backstop each said "the
 * opening is done, so open", from the phase they were created under. On a slow
 * machine one landed just after a press outside had started the close, and the
 * window sat open for good while the shell said closed. The other way round
 * left the shell open with no window, so the arcade's command was never taken.
 * CI failed four runs in five on it; a two-core container, two in four.
 */
describe("what a finished motion settles on", () => {
  it("is the shell's word, whatever phase the signal was created under", () => {
    for (const current of ["closed", "opening", "open", "closing"] as const) {
      expect(dockSettle(current, true)).toBe("open");
      expect(dockSettle(current, false)).toBe("closed");
    }
  });

  it("cannot reopen a window the shell has closed", () => {
    // open, then a press outside: the close is queued first, the late signal second.
    const afterClose = dockPhaseFor("opening", false, false);
    expect(afterClose).toBe("closing");
    expect(dockSettle(afterClose, false)).toBe("closed");
  });

  it("cannot unmount a window the shell has opened again", () => {
    const afterOpen = dockPhaseFor("closing", true, false);
    expect(afterOpen).toBe("opening");
    expect(dockSettle(afterOpen, true)).toBe("open");
  });
});


describe("TermDock settles through dockSettle", () => {
  const src = readFileSync(join(process.cwd(), "components", "TermDock.tsx"), "utf8");
  it("never decides the next phase from the phase in a closure", () => {
    expect(src).not.toMatch(/setPhase\(phase ===/);
    expect(src).not.toMatch(/if \(phase === "opening"\) setPhase/);
    expect(src).toMatch(/dockSettle\(current, shellStore\.get\(\)\.open\)/);
  });
});
