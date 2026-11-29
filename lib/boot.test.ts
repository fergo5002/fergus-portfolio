import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BOOTING_CLASS,
  BOOT_FAILSAFE_HANDLE,
  BOOT_FAILSAFE_MS,
  BOOT_FLOOR_MS,
  BOOT_PHASES,
  BOOT_REARM_MS,
  BOOT_WATCHDOG_MS,
  SESSION_KEY,
  SETTINGS_KEY,
  STRIKE_FADE_MS,
  armBootFailsafe,
  bootInlineScript,
  bootPhases,
  bootTimeline,
  disarmBootFailsafe,
  BOOT,
  POWER_ON_MS,
  bootFloorMs,
} from "./boot";
import type { BootSnapshot } from "./boot";

/**
 * Runs the real inline script against a stub DOM.
 *
 * The point of building the script in a module is that it can be executed here.
 * As a string literal in the layout it was the one part of the app nothing could
 * assert on, which is how a two and a half second error in it shipped.
 *
 * Every global the script touches is passed in as a parameter, which shadows the
 * real one inside the function body. So this exercises the exact string that
 * goes into <head>, with no copy to drift.
 */
function runInlineScript(
  opts: {
    pathname?: string;
    booted?: boolean;
    reducedMotion?: boolean;
    settings?: Record<string, unknown>;
  } = {},
) {
  const classes = new Set<string>();
  const dataset: Record<string, string> = {};
  const styles: Record<string, string> = {};
  const documentElement = {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    dataset,
    style: {
      setProperty: (k: string, v: string) => {
        styles[k] = v;
      },
    },
  };

  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;
  const setTimeoutStub = (fn: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  };

  const win: Record<string, unknown> = {
    matchMedia: () => ({ matches: Boolean(opts.reducedMotion) }),
    setTimeout: setTimeoutStub,
  };
  const doc = { documentElement };

  new Function(
    "window",
    "document",
    "location",
    "localStorage",
    "sessionStorage",
    "setTimeout",
    bootInlineScript(),
  )(
    win,
    doc,
    { pathname: opts.pathname ?? "/" },
    { getItem: () => JSON.stringify(opts.settings ?? {}) },
    { getItem: () => (opts.booted ? "1" : null) },
    setTimeoutStub,
  );

  return { classes, dataset, styles, timers, win, doc };
}

type BootState = ReturnType<typeof runInlineScript>;

/**
 * Runs `fn` with the stub standing in for the real globals, then puts everything
 * back exactly as it was, including deleting properties that did not exist
 * before rather than leaving them set to undefined.
 */
function withStubbedGlobals<T>(state: BootState, fn: () => T): T {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadWindow = "window" in g;
  const hadDocument = "document" in g;
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevClear = g.clearTimeout;

  g.window = state.win;
  g.document = state.doc;
  g.clearTimeout = (id: number) => {
    state.timers.delete(id);
  };
  try {
    return fn();
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadDocument) g.document = prevDocument;
    else delete g.document;
    g.clearTimeout = prevClear;
  }
}

/** The handle currently parked on the stub window, or 0/undefined. */
const handleOf = (state: BootState) => state.win[BOOT_FAILSAFE_HANDLE] as number | undefined;

/** The brace-matched body after `opener`, so a grep can be held to one function. */
function block(source: string, opener: string): string {
  const at = source.indexOf(opener);
  if (at < 0) throw new Error(`block not found: ${opener}`);
  const open = source.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error(`unterminated block: ${opener}`);
}

/**
 * The sequence as a pure function of elapsed time.
 *
 * Until 2026-11-29 this was seven seconds of BIOS: a header, a memory test, a
 * read-out of the visitor's machine, device lines and the beam tracing the
 * mark. Fergus asked for a television instead: the tube strikes a line across
 * the middle and the picture opens out of it. What is left is three phases,
 * still read off the one frame clock, so a slow machine lands the same line at
 * the same moment in fewer frames.
 */
describe("bootTimeline", () => {
  /** The fields that must never go backwards. `phase` is covered by `step`. */
  const FORWARD: (keyof BootSnapshot)[] = ["step", "line"];

  it("only ever moves forward", () => {
    const floor = bootFloorMs(BOOT);
    let prev = bootTimeline(BOOT, -50);
    for (let e = -49; e <= floor + 300; e++) {
      const next = bootTimeline(BOOT, e);
      for (const key of FORWARD) {
        expect(next[key] as number, `${key} at ${e}ms`).toBeGreaterThanOrEqual(prev[key] as number);
      }
      if (prev.done) expect(next.done, `done went false at ${e}ms`).toBe(true);
      prev = next;
    }
  });

  it("finishes exactly at the floor", () => {
    const floor = bootFloorMs(BOOT);
    expect(bootTimeline(BOOT, floor - 1).done).toBe(false);
    expect(bootTimeline(BOOT, floor - 1).phase).toBe("line");
    expect(bootTimeline(BOOT, floor).done).toBe(true);
    expect(bootTimeline(BOOT, floor).phase).toBe("done");
    // And stays there, however late the frame that notices.
    expect(bootTimeline(BOOT, floor + 60_000).done).toBe(true);
  });

  it("is off, then a line, then done, and nothing else", () => {
    const seen: string[] = [];
    for (let e = 0; e <= bootFloorMs(BOOT); e++) {
      const { phase } = bootTimeline(BOOT, e);
      if (seen[seen.length - 1] !== phase) seen.push(phase);
    }
    expect(seen).toEqual(["off", "line", "done"]);
    expect([...BOOT_PHASES]).toEqual(["off", "line", "done"]);
    expect(bootPhases(BOOT).map((span) => span.phase)).toEqual(["off", "line", "done"]);
  });

  it("starts the line as a dot and has it right across by the end", () => {
    expect(bootTimeline(BOOT, 0).line).toBe(0);
    expect(bootTimeline(BOOT, BOOT.strikeMs).line).toBe(0);
    expect(bootTimeline(BOOT, bootFloorMs(BOOT)).line).toBe(1);
    expect(bootTimeline(BOOT, 60_000).line).toBe(1);
  });

  it("snaps the line out rather than crawling it: most of the width in the first half", () => {
    // Deflection coming up is not a progress bar. The line is most of the way
    // across in the first half of its time and settles into the edges.
    const half = bootTimeline(BOOT, BOOT.strikeMs + BOOT.lineMs / 2).line;
    expect(half).toBeGreaterThan(0.8);
    expect(half).toBeLessThan(1);
  });

  it("keeps the tube dark until the strike, then lets the line through", () => {
    // Genuinely off: the cover is up for the whole of `off` and gone once the
    // strike has faded in.
    expect(bootTimeline(BOOT, 0).cover).toBe(1);
    expect(bootTimeline(BOOT, BOOT.strikeMs - 1).cover).toBe(1);
    expect(bootTimeline(BOOT, BOOT.strikeMs + STRIKE_FADE_MS).cover).toBe(0);
    expect(bootTimeline(BOOT, bootFloorMs(BOOT)).cover).toBe(0);
  });

  it("types nothing: the BIOS, the POST and the mark are gone from the module", () => {
    const src = readFileSync(join(process.cwd(), "lib", "boot.ts"), "utf8");
    expect(src).not.toMatch(/HEAD_LINES|DEVICE_LINES|typedCount|PHONE_BOOT|FULL_BOOT|pickBootProfile/);
    expect(existsSync(join(process.cwd(), "lib", "post.ts"))).toBe(false);
  });
});

describe("the boot timings", () => {
  it("keeps the floor honest", () => {
    // Not a magic number: recomputed from the parts so a change to either
    // timing shows up here too.
    expect(BOOT_FLOOR_MS).toBe(BOOT.strikeMs + BOOT.lineMs);
    expect(bootFloorMs(BOOT)).toBe(BOOT_FLOOR_MS);
  });

  it("has the page fully open in about a second (Fergus, 2026-11-29: shorter, a lot faster)", () => {
    // The old boot hid the page for 7.3 seconds on a desktop and 3.8 on a
    // phone. This one is the line and then the page opening out of it.
    expect(BOOT_FLOOR_MS).toBeLessThanOrEqual(500);
    expect(BOOT_FLOOR_MS + POWER_ON_MS).toBeLessThanOrEqual(1200);
    // Long enough to be seen at all: a line that lasts three frames is a flash.
    expect(BOOT.lineMs).toBeGreaterThanOrEqual(200);
  });

  it("opens the page for as long as the stylesheet's power-on runs", () => {
    const css = readFileSync(join(process.cwd(), "app", "globals.css"), "utf8");
    expect(css).toContain(`animation: power-on ${POWER_ON_MS}ms`);
  });

  it("outlasts the floor with the watchdog, by a margin a slow machine can use", () => {
    // The watchdog is the one timer that can cut a live sequence short. It must
    // never be the thing that ends a healthy boot.
    expect(BOOT_WATCHDOG_MS).toBeGreaterThan(bootFloorMs(BOOT) * 2);
  });

  /**
   * Note what is deliberately NOT asserted here: that the failsafe outlasts the
   * floor. It happens to, now that the boot is half a second, and it is still
   * not a constraint: truncation is prevented by ownership, not by arithmetic.
   * That is what the disarm and re-arm tests below are for.
   */
  it("gives the watchdog the last word on a run that did start", () => {
    expect(BOOT_WATCHDOG_MS).toBeGreaterThan(BOOT_FLOOR_MS);
  });

  it("waits less the second time, having already hidden the page once", () => {
    expect(BOOT_REARM_MS).toBeLessThan(BOOT_FAILSAFE_MS);
  });
});

describe("bootInlineScript", () => {
  it("always flags .js, whatever else it decides", () => {
    expect(runInlineScript({ pathname: "/writing" }).classes.has("js")).toBe(true);
  });

  it("restores the saved theme and CRT settings before paint", () => {
    const { dataset, classes, styles } = runInlineScript({
      settings: { theme: "amber", crtEnabled: false, scanlines: 0.4 },
    });
    expect(dataset.theme).toBe("amber");
    expect(classes.has("crt-off")).toBe(true);
    expect(styles["--scanline-intensity"]).toBe("0.4");
  });

  it("survives unparseable settings rather than taking the page down", () => {
    const classes = new Set<string>();
    expect(() =>
      new Function(
        "window",
        "document",
        "location",
        "localStorage",
        "sessionStorage",
        "setTimeout",
        bootInlineScript(),
      )(
        {},
        {
          documentElement: {
            classList: {
              add: (c: string) => classes.add(c),
              remove: () => {},
              contains: () => false,
            },
            dataset: {},
            style: { setProperty: () => {} },
          },
        },
        { pathname: "/writing" },
        { getItem: () => "{{{not json" },
        { getItem: () => null },
        () => 1,
      ),
    ).not.toThrow();
    expect(classes.has("js")).toBe(true);
  });

  it("hides the page and arms the failsafe on a first visit to the landing page", () => {
    const state = runInlineScript();
    expect(state.classes.has(BOOTING_CLASS)).toBe(true);
    expect(state.timers.get(handleOf(state)!)?.ms).toBe(BOOT_FAILSAFE_MS);
  });

  it.each([
    ["a route BootSequence never mounts on", { pathname: "/writing" }],
    ["a session that has already booted", { booted: true }],
    ["a visitor who asked for reduced motion", { reducedMotion: true }],
  ])("never hides the page for %s", (_label, opts) => {
    const state = runInlineScript(opts);
    // Hiding without a BootSequence to reveal it is how a route gets stuck blank.
    expect(state.classes.has(BOOTING_CLASS)).toBe(false);
    expect(state.timers.size).toBe(0);
    expect(handleOf(state)).toBeUndefined();
  });

  it("reveals the page itself if the boot code never arrives", () => {
    const state = runInlineScript();
    state.timers.get(handleOf(state)!)!.fn();
    expect(state.classes.has(BOOTING_CLASS)).toBe(false);
    expect(handleOf(state)).toBe(0);
  });

  it("reads the same storage keys BootSequence writes", () => {
    // A rename on one side only would mean the boot replayed on every
    // navigation, or never replayed at all.
    expect(bootInlineScript()).toContain(SESSION_KEY);
    expect(bootInlineScript()).toContain(SETTINGS_KEY);
  });
});

/**
 * Exactly one thing may own the reveal at a time. These tests walk the handover
 * in both directions, because getting the second direction wrong is how a page
 * ends up hidden with no timer left anywhere to unhide it.
 */
describe("ownership of the reveal", () => {
  it("disarming stops the failsafe truncating the animation", () => {
    const state = runInlineScript();
    const armed = handleOf(state)!;
    expect(state.timers.has(armed)).toBe(true);

    withStubbedGlobals(state, () => disarmBootFailsafe());

    expect(state.timers.has(armed)).toBe(false);
    // Still hidden: BootSequence owns the reveal outright from here, which is
    // the whole point. Nothing on a fixed delay can unhide the page underneath
    // a sequence that is still playing.
    expect(state.classes.has(BOOTING_CLASS)).toBe(true);
  });

  it("re-arms when BootSequence goes away without finishing", () => {
    const state = runInlineScript();
    withStubbedGlobals(state, () => disarmBootFailsafe()); // mount
    expect(state.timers.size).toBe(0);

    withStubbedGlobals(state, () => armBootFailsafe(BOOT_REARM_MS)); // unmount, unfinished

    const rearmed = handleOf(state)!;
    expect(state.timers.get(rearmed)?.ms).toBe(BOOT_REARM_MS);

    state.timers.get(rearmed)!.fn();
    expect(state.classes.has(BOOTING_CLASS)).toBe(false);
  });

  it("does not re-arm once the page is already revealed", () => {
    // Returning ownership after a normal finish must not resurrect a timer that
    // would have nothing to do.
    const state = runInlineScript();
    withStubbedGlobals(state, () => disarmBootFailsafe());
    state.classes.delete(BOOTING_CLASS); // finish() revealed the page

    withStubbedGlobals(state, () => armBootFailsafe(BOOT_REARM_MS));

    expect(state.timers.size).toBe(0);
  });

  it("never leaves two failsafes running at once", () => {
    const state = runInlineScript();
    withStubbedGlobals(state, () => {
      armBootFailsafe(BOOT_REARM_MS);
      armBootFailsafe(BOOT_REARM_MS);
      armBootFailsafe(BOOT_REARM_MS);
    });
    expect(state.timers.size).toBe(1);
  });

  it("survives the mount/unmount churn StrictMode and Fast Refresh produce", () => {
    const state = runInlineScript();
    for (let i = 0; i < 3; i++) {
      withStubbedGlobals(state, () => disarmBootFailsafe()); // mount
      expect(state.timers.size).toBe(0);
      withStubbedGlobals(state, () => armBootFailsafe(BOOT_REARM_MS)); // unmount
      expect(state.timers.size).toBe(1);
    }
    // Settles owned by whoever mounted last, and the page is still hidden.
    withStubbedGlobals(state, () => disarmBootFailsafe());
    expect(state.timers.size).toBe(0);
    expect(state.classes.has(BOOTING_CLASS)).toBe(true);
  });

  it("is safe when no failsafe was ever armed", () => {
    const state = runInlineScript({ reducedMotion: true });
    expect(() => withStubbedGlobals(state, () => disarmBootFailsafe())).not.toThrow();
    expect(handleOf(state)).toBe(0);
  });

  it("leaves no globals behind", () => {
    // The stubs are installed on globalThis, so a leak here would quietly change
    // how every later test in the file behaves.
    const state = runInlineScript();
    withStubbedGlobals(state, () => disarmBootFailsafe());
    expect("window" in globalThis).toBe(false);
    expect("document" in globalThis).toBe(false);
  });
});

/**
 * A COUPLING CHECK, not a behavioural one, and worth being honest about.
 *
 * vitest runs this project in a `node` environment with no DOM, and `include` is
 * `**\/*.test.ts`, so no test here can mount a React component. Everything above
 * proves that `disarmBootFailsafe` and `armBootFailsafe` behave correctly; none
 * of it proves BootSequence calls them. Delete either call and the suite above
 * stays green while the bug this commit fixes comes straight back.
 *
 * These greps close that specific hole and nothing more. They will not catch a
 * call moved somewhere useless. A jsdom environment and a real mount test would,
 * and is the right thing to add the next time this file needs work.
 */
describe("BootSequence is wired to the failsafe", () => {
  const src = readFileSync(join(process.cwd(), "components", "BootSequence.tsx"), "utf8");

  it("takes ownership of the reveal on mount", () => {
    expect(src).toMatch(/disarmBootFailsafe\(\)/);
  });

  it("hands ownership back if it unmounts before finishing", () => {
    // `\b` matters: `armBootFailsafe` is a substring of `disarmBootFailsafe`, so
    // without the boundary this would happily accept a cleanup that disarmed a
    // second time and left nothing to reveal the page. `s` and `a` are both word
    // characters, so the boundary cannot match inside the longer name.
    expect(src).toMatch(/!finishedRef\.current[\s\S]{0,120}\barmBootFailsafe\(/);
  });

  it("arms a watchdog against stalling", () => {
    expect(src).toMatch(/setTimeout\([\s\S]{0,120}finishRef\.current\(\)[\s\S]{0,120}BOOT_WATCHDOG_MS/);
  });

  it("clears both of its own timers on unmount", () => {
    expect(src).toMatch(/clearTimeout\(strike\)/);
    expect(src).toMatch(/clearTimeout\(watchdog\)/);
  });

  it("reveals the page and drops the overlay together", () => {
    // Separated by the power-on flourish, a throw between them stranded the
    // overlay on top of a visible site.
    // And in the same task: the overlay is dropped with flushSync, so the reveal
    // and the drop are one commit. As a plain state update it waited for
    // React's next commit, behind a software-rendered frame, and the overlay
    // outlived the reveal by up to 284ms (scripts/boot-check.mjs, 2026-09-27).
    expect(src).toMatch(/classList\.remove\(BOOTING_CLASS\);\s*\n\s*flushSync\(\(\) => setBooting\(false\)\);/);
  });

  it("reads the one frame clock and never starts a loop of its own", () => {
    // AGENTS.md: SystemProvider owns the only rAF loop. The old sequence ran
    // two of its own plus about 430 chained timeouts.
    expect(src).toMatch(/onFrame\(\(time\)/);
    expect(src).not.toMatch(/requestAnimationFrame/);
    expect(src).toMatch(/bootTimeline\(BOOT, /);
  });

  it("never sets state from inside the frame callback", () => {
    // Text goes through refs and continuous values through CSS variables on
    // the elements that use them. The one state change the sequence ends on,
    // dropping the overlay, is handed to a timeout rather than made here.
    const at = src.indexOf("onFrame((time)");
    const body = block(src.slice(at), "=>");
    expect(body.length).toBeGreaterThan(200);
    expect(body).not.toMatch(/\bset(?!Property|Timeout|Attribute)[A-Z]\w*\(/);
    expect(body).not.toMatch(/documentElement\.style/);
    expect(body).toMatch(/setTimeout\(\(\) => finishRef\.current\(\), 0\)/);
  });

  it("never leaves the tube dark if it unmounts part-way", () => {
    // The re-arm reveals the page a second later; a tube still switched off
    // behind it would show the page on a black screen with no rain and no
    // phosphor. The arcade entrance keeps the same rule for the same reason.
    expect(src).toMatch(/if \(!finishedRef\.current\) \{[\s\S]{0,400}bootTarget = 1;[\s\S]{0,80}targetLive = 1;/);
  });

  it("draws one line and offers no skip: there is nothing left to skip", () => {
    // A control that can do nothing must not be rendered. The line lasts a
    // quarter of a second; a click or a key still ends it.
    expect(src).not.toMatch(/boot__skip|boot__inner|boot__mark/);
    expect(src).toMatch(/className="boot__line"/);
    expect(src).toMatch(/onClick=\{finish\}/);
    // And a key: on the document, since nothing in the overlay can hold focus.
    expect(src).toMatch(/document\.addEventListener\("keydown", onKey\)/);
    expect(src).toMatch(/document\.removeEventListener\("keydown", onKey\)/);
    expect(src).toMatch(/publish\(lineRef\.current, "--line", snap\.line\)/);
  });

  it("keeps the overlay out of PostHog's autocapture", () => {
    // The overlay is costume and a click on it is not an interaction worth an
    // event. It carried the visitor's own readings until 2026-11-29; the class
    // stays so nothing drawn here later can be lifted either.
    expect(src).toMatch(/className="boot ph-no-capture"/);
  });

  it("stops reading the frame clock the moment it finishes", () => {
    // Otherwise the timeline runs on behind the revealed page: a skip mid-trace
    // left the beam tracing the mark into the phosphor for about 600ms after
    // the overlay went, and a skip before the mode switch could still throw its
    // relay (2026-09-27; scripts/boot-check.mjs "a skip mid-trace takes the
    // beam with it" is the browser half of this guard).
    expect(src).toMatch(/stopFrames\.current = unsubscribe;/);
    expect(src).toMatch(/finishedRef\.current = true;\s*\n\s*stopFrames\.current\(\);/);
  });

  it("re-arms the watchdog from the first frame the boot actually runs", () => {
    // The watchdog is armed at mount, but the sequence only advances on frames.
    // A tab opened in the background gets none until it is shown, and a boot
    // that started 15 seconds late was cut off 5 seconds in (code review,
    // 2026-09-27). Armed at mount still covers a boot that never gets a frame.
    expect(src).toMatch(
      /if \(struckAt < 0\) \{\s*struckAt = time;\s*window\.clearTimeout\(watchdog\);\s*watchdog = window\.setTimeout\(\(\) => finishRef\.current\(\), BOOT_WATCHDOG_MS\);/,
    );
  });

  it("draws the line with the beam through lib/beam.ts, and lets go of it", () => {
    expect(src).toMatch(/writeBeam\(frame\.current, /);
    expect(src).toMatch(/clearBeam\(/);
  });

  it("reads nothing about the visitor, and stores and sends nothing", () => {
    // Client-only, never stored, never sent. The one storage write is the boot
    // marker, and it carries a constant.
    const writes = [...src.matchAll(/(?:local|session)Storage\.setItem\(([^)]*)\)/g)].map((m) => m[1]);
    expect(writes).toEqual(['SESSION_KEY, "1"']);
    expect(src).not.toMatch(/fetch\(|sendBeacon|posthog/);
    expect(src).not.toMatch(/hardwareConcurrency|deviceMemory|timeZone|navigator\./);
  });

  it("brings its own stylesheet and no longer needs the Typewriter", () => {
    expect(src).toMatch(/import "\.\/boot\.css";/);
    expect(src).not.toMatch(/Typewriter/);
    expect(existsSync(join(process.cwd(), "components", "Typewriter.tsx"))).toBe(false);
  });

  it("keeps the flourish from being able to strand the overlay", () => {
    // The adjacency above is the belt. This is the braces: whatever runs after
    // the reveal is wrapped, so a failure in decoration cannot take the page
    // with it, and cannot escape when the watchdog is the caller (a throw inside
    // a setTimeout callback reaches no error boundary at all).
    expect(src).toMatch(/setBooting\(false\)\);[\s\S]{0,400}\btry\s*\{[\s\S]{0,400}degauss\(\)/);
  });
});

describe("one boot for every screen (Fergus, 2026-11-29)", () => {
  // There were two profiles, because seven seconds was too long for a phone.
  // Half a second is not, so a phone and a desktop get the same line.
  it("is what BootSequence reads", () => {
    const source = readFileSync(join(process.cwd(), "components", "BootSequence.tsx"), "utf8");
    expect(source).toContain("bootTimeline(BOOT, ");
    expect(source).not.toMatch(/pickBootProfile|pointer: coarse/);
  });

  it("never types the retired name, because it types nothing", () => {
    for (const file of [["lib", "boot.ts"], ["components", "BootSequence.tsx"]]) {
      const source = readFileSync(join(process.cwd(), ...file), "utf8");
      expect(source.toLowerCase()).not.toContain("/usr/presterly");
    }
  });
});
