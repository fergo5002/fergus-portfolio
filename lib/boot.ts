/**
 * Everything that decides how long the cold-start sequence lasts, plus the
 * inline script that guards it and the two calls that hand ownership of the
 * reveal back and forth.
 *
 * **Why this file exists.** Two files have to agree about the boot animation and
 * they did not. `app/layout.tsx` ships a pre-paint script that hides the page
 * during boot and reveals it again if the boot code never arrives;
 * `components/BootSequence.tsx` is the boot code. The reveal was set to 4000 ms
 * on the stated assumption that four seconds was "longer than the boot
 * animation". The floor was 6418 ms then. So on every first visit the site was
 * unhidden 2.4 seconds early and the landing page appeared underneath a BIOS
 * screen that was still typing. Measured on production before the fix:
 * `booting` went false at 5333 ms with the overlay still mounted.
 *
 * **The fix is not a bigger number.** The sequence was a chain of roughly 430
 * `setTimeout` ticks, and a browser schedules those however it likes: a hidden
 * tab clamps each one to about a second, which turns a six second animation into
 * a six minute one (measured, not guessed: 955 ms for a requested 11 ms). No
 * fixed delay can win that race, so the failsafe does not enter it. It answers
 * one question only, "did the boot code ever arrive", and `BOOT_FLOOR_MS` is
 * deliberately irrelevant to it.
 *
 * **Ownership of the reveal.** Exactly one thing is responsible for removing
 * `booting` at any moment, and it is always the most specific thing available:
 *
 *  - nothing mounted yet ....... the inline failsafe, `BOOT_FAILSAFE_MS`
 *  - BootSequence mounted ...... BootSequence, via `finish()`
 *  - ...and then stalled ....... its own watchdog, `BOOT_WATCHDOG_MS`
 *  - ...and then unmounted ..... the failsafe again, re-armed at `BOOT_REARM_MS`
 *
 * That last row is the one that is easy to miss. Disarming a safety net means
 * inheriting every case it was quietly covering, and an unmount mid-boot would
 * otherwise leave `booting` set with no timer anywhere to clear it, which is a
 * blank page with no recovery short of a reload. It is reached by a plain click:
 * `BootSequence` lives in `app/page.tsx`, so navigating off the landing page
 * while the line is striking unmounts it. A render error in any of the components
 * it wraps does the same, as does an `error.tsx` boundary or Fast Refresh.
 */

export const SESSION_KEY = "fergusos_booted";
export const SETTINGS_KEY = "fergusos_settings";
export const BOOTING_CLASS = "booting";

/**
 * How long the black cover takes to lift once the line has struck. A tube's
 * line does not fade in, it arrives; this only takes the edge off a first frame
 * that would otherwise pop.
 */
export const STRIKE_FADE_MS = 90;

/**
 * How long the page takes to open out of the line once the boot hands over:
 * the `power-on` animation in `app/globals.css`. `lib/boot.test.ts` holds the
 * two together.
 */
export const POWER_ON_MS = 620;

/**
 * The whole boot, as two durations on one clock.
 *
 * Until 2026-11-29 this was a BIOS: a header, a memory test, a read-out of the
 * visitor's own machine, six device lines and the beam tracing the site's mark,
 * 7.3 seconds on a desktop and 3.8 on a phone, with a skip button. Fergus asked
 * for something shorter, "like a TV opening": the way an old set came on as a
 * line across the middle and just opened up. So that is all of it now:
 *
 *   off .... the tube is genuinely off (`strikeMs`, the one phase a timer runs)
 *   line ... the line strikes as a dot in the middle of the glass and snaps
 *            out to the edges of the page column
 *   done ... `BootSequence` hands over, and the page opens out of that line
 *            (`POWER_ON_MS`)
 *
 * One profile for every screen. There were two because seven seconds was too
 * long for a phone; half a second is not.
 */
export type BootProfile = {
  readonly strikeMs: number;
  readonly lineMs: number;
};

export const BOOT: BootProfile = {
  strikeMs: 180,
  lineMs: 280,
};

/** Every phase of the boot, in the order they play. `done` is the open-ended last one. */
export const BOOT_PHASES = ["off", "line", "done"] as const;
export type BootPhase = (typeof BOOT_PHASES)[number];
export type PhaseSpan = { readonly phase: BootPhase; readonly start: number; readonly end: number };

/** When each phase starts and ends, in milliseconds from the moment the overlay mounted. */
export function bootPhases(profile: BootProfile): readonly PhaseSpan[] {
  const struck = profile.strikeMs;
  const open = struck + profile.lineMs;
  return [
    { phase: "off", start: 0, end: struck },
    { phase: "line", start: struck, end: open },
    { phase: "done", start: open, end: Infinity },
  ];
}

/**
 * The floor: the moment `bootTimeline` reports `done`. Both terms are durations
 * the sequence can only reach late, never early: the strike is a timer that can
 * fire late, and the line is read off a clock that starts when it does.
 */
export function bootFloorMs(profile: BootProfile): number {
  return profile.strikeMs + profile.lineMs;
}

/** What the screen should show at one instant of the boot. */
export type BootSnapshot = {
  readonly phase: BootPhase;
  /** Index of `phase` in `BOOT_PHASES`. Never decreases. */
  readonly step: number;
  /** 0..1: how far the line has opened from a dot to the full width. Eased. */
  readonly line: number;
  /** 0..1 opacity of the black cover: the tube off. */
  readonly cover: number;
  readonly done: boolean;
};

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The whole sequence as a pure function of elapsed time.
 *
 * `BootSequence` calls this once a frame from the one frame clock and writes the
 * result through CSS variables, so what is on screen is a function of the clock
 * and nothing else. A frame that arrives late catches up rather than falling
 * behind, and the sequence ends at `bootFloorMs(profile)` on every machine that
 * is drawing frames at all.
 *
 * The line eases out hard (a cubic): horizontal deflection comes up at once, so
 * the line is most of the way across in the first half of its time and settles
 * into the edges. A linear line reads as a progress bar.
 */
export function bootTimeline(profile: BootProfile, elapsedMs: number): BootSnapshot {
  const e = Number.isNaN(elapsedMs) ? 0 : Math.max(0, elapsedMs);
  const floor = bootFloorMs(profile);
  const step = e < profile.strikeMs ? 0 : e < floor ? 1 : 2;
  const t = profile.lineMs > 0 ? clamp01((e - profile.strikeMs) / profile.lineMs) : e >= floor ? 1 : 0;
  const cover = e < profile.strikeMs ? 1 : 1 - (e - profile.strikeMs) / STRIKE_FADE_MS;
  return {
    phase: BOOT_PHASES[step],
    step,
    line: 1 - (1 - t) ** 3,
    cover: clamp01(cover),
    done: step === 2,
  };
}

/**
 * The shortest the sequence can possibly run. A floor, not an estimate: the
 * strike is a timer the browser may run late, and the line is read off a clock
 * that starts at the strike, so nothing can land early.
 *
 * No delay in this file is derived from it. It is recorded because getting it
 * wrong by 2.4 seconds is what caused the bug at the top of this file, and it is
 * asserted against `BOOT_WATCHDOG_MS` in the tests, since the watchdog is the
 * one remaining timer that can cut a live sequence short.
 */
export const BOOT_FLOOR_MS = bootFloorMs(BOOT);

/**
 * How long the inline script waits for `BootSequence` before revealing the page
 * itself.
 *
 * Deliberately short, and deliberately NOT compared against `BOOT_FLOOR_MS`.
 * `booting` hides the whole page, and this is the only thing that lifts it when
 * the JavaScript chunk never turns up: a blocked subresource, a stripped in-app
 * webview, a renderer that fetches selectively. Every second added here is a
 * second of blank page for somebody in that position, including a crawler. It
 * cannot truncate the animation because `BootSequence` disarms it on mount.
 */
export const BOOT_FAILSAFE_MS = 4000;

/**
 * How long the failsafe waits after `BootSequence` has unmounted without
 * finishing. Shorter than the first wait: by this point the page has already
 * been hidden for a while, and whatever was going to render has had its chance.
 */
export const BOOT_REARM_MS = 1000;

/**
 * How long `BootSequence` gives itself before finishing regardless. Covers the
 * case neither of the above can: mounted, took ownership, then stalled part-way
 * through. Finishes through `finish()` so the tube still powers on properly
 * rather than the overlay simply vanishing.
 *
 * Since the sequence is read off the frame clock, "stalled" now means no frames
 * at all: a tab that stays hidden, a main thread that never yields. A slow
 * machine still finishes at the floor, only in fewer frames. So this can stay
 * well clear of the floor, which `lib/boot.test.ts` holds at twice over.
 */
export const BOOT_WATCHDOG_MS = 20_000;

/**
 * Where the inline script parks its timer handle so `BootSequence` can cancel
 * it. A property on `window` rather than a module value because the two run in
 * different worlds: one is a raw string in `<head>`, the other is a React chunk.
 */
export const BOOT_FAILSAFE_HANDLE = "__fergusosBootFailsafe";

/**
 * The pre-paint script, as a string, for `app/layout.tsx` to inline.
 *
 * Built here rather than written into the JSX so it can be executed by a test.
 * It used to be a string literal in the layout, which is exactly why a two and a
 * half second error in it shipped: there was nothing that could fail.
 *
 * It runs before first paint and does four things:
 *
 *  1. Flags `.js` on `<html>` for progressive effects. Raster pre-hiding uses
 *     the later `.navigated` flag instead, so a hard load stays readable while
 *     the JavaScript is on its way.
 *  2. Restores the saved phosphor theme before paint, so a returning visitor on
 *     amber never sees a flash of green.
 *  3. On the landing page only, if this session has not booted and the user
 *     allows motion, marks `<html>` as `.booting` so CSS hides the chrome until
 *     the boot overlay takes over. Path-gated because `BootSequence` only mounts
 *     on "/", and any other route would be stuck hidden.
 *  4. Arms the failsafe described above.
 *
 * The constants are spliced in with `JSON.stringify` rather than quoted by hand.
 * None of them can currently break out of a string literal, but a future key
 * containing an apostrophe would silently produce broken markup, and correctness
 * by construction costs nothing here.
 */
export function bootInlineScript(): string {
  const settingsKey = JSON.stringify(SETTINGS_KEY);
  const sessionKey = JSON.stringify(SESSION_KEY);
  const bootingClass = JSON.stringify(BOOTING_CLASS);
  return (
    "(function(){var d=document.documentElement;d.classList.add('js');" +
    `try{var s=JSON.parse(localStorage.getItem(${settingsKey})||'{}');` +
    "if(s.theme)d.dataset.theme=s.theme;" +
    "if(s.crtEnabled===false)d.classList.add('crt-off');" +
    "if(typeof s.scanlines==='number')d.style.setProperty('--scanline-intensity',String(s.scanlines));" +
    "}catch(e){}" +
    "try{if(location.pathname!=='/')return;" +
    `var b=sessionStorage.getItem(${sessionKey});` +
    "var r=window.matchMedia('(prefers-reduced-motion: reduce)').matches;" +
    `if(!b&&!r){d.classList.add(${bootingClass});` +
    `window[${JSON.stringify(BOOT_FAILSAFE_HANDLE)}]=setTimeout(function(){` +
    `d.classList.remove(${bootingClass});` +
    `window[${JSON.stringify(BOOT_FAILSAFE_HANDLE)}]=0;` +
    `},${BOOT_FAILSAFE_MS});` +
    "}}catch(e){}})();"
  );
}

/**
 * Disarms the inline failsafe, because `BootSequence` is now responsible for the
 * reveal. Its whole purpose is to cover the boot code not running, and the boot
 * code is running, so the timer has no job left. This is what stops a fixed
 * delay from ever cutting the animation short.
 *
 * Pair every call with `armBootFailsafe()` on the way back out. Taking ownership
 * without returning it is how a page ends up hidden with no timer anywhere.
 */
export function disarmBootFailsafe(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as Record<string, number | undefined>;
  const handle = w[BOOT_FAILSAFE_HANDLE];
  if (handle) clearTimeout(handle);
  w[BOOT_FAILSAFE_HANDLE] = 0;
}

/**
 * Hands ownership of the reveal back to the failsafe, for when `BootSequence`
 * goes away before it finished: a navigation off the landing page mid-boot, a
 * render error in one of the components it wraps, an `error.tsx` boundary taking
 * over, Fast Refresh in development.
 *
 * A no-op when the page is not hidden, so returning ownership after a normal
 * finish cannot resurrect a timer that would do nothing.
 */
export function armBootFailsafe(delayMs: number = BOOT_REARM_MS): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root.classList.contains(BOOTING_CLASS)) return;

  const w = window as unknown as Record<string, number | undefined>;
  const existing = w[BOOT_FAILSAFE_HANDLE];
  if (existing) clearTimeout(existing);
  w[BOOT_FAILSAFE_HANDLE] = window.setTimeout(() => {
    root.classList.remove(BOOTING_CLASS);
    w[BOOT_FAILSAFE_HANDLE] = 0;
  }, delayMs);
}
