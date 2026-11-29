"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useSystem } from "@/components/system/SystemProvider";
import {
  BOOT,
  BOOTING_CLASS,
  BOOT_REARM_MS,
  BOOT_WATCHDOG_MS,
  POWER_ON_MS,
  SESSION_KEY,
  armBootFailsafe,
  bootTimeline,
  disarmBootFailsafe,
} from "@/lib/boot";
import { clearBeam, readBeam, writeBeam } from "@/lib/beam";
import { BEAM_WRITER, bootLineEnds, writeBootBeam } from "@/lib/boot-beam";
import type { BeamWriter, Box } from "@/lib/boot-beam";
import "./boot.css";

/** An element's box in viewport pixels, or null when it is not there to measure. */
function boxOf(el: Element | null): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
}

/**
 * Renders its children immediately (good for SSR / no-JS / SEO) and, on the first
 * visit of a session, switches the set on.
 *
 * The tube is genuinely off. Then it strikes: a dot in the middle of the glass
 * that snaps out into a bright line across the page column, drawn on the
 * overlay and laid into the phosphor by the beam so the tube remembers it. The
 * page opens out of that line, top and bottom, the way an old television's
 * picture did, and the phosphor's memory of the line fades behind it. About a
 * second from black to a readable page.
 *
 * Until 2026-11-29 this was a seven second BIOS (see `lib/boot.ts`). Fergus
 * asked for the television.
 *
 * The line is `bootTimeline` read once a frame off the one frame clock and
 * written through CSS variables. The only timers are the strike, the watchdog
 * and the handoff, so a slow machine lands the same line at the same moment in
 * fewer frames.
 *
 * A click or a key ends it at once, it is never shown twice in a session, and
 * never under `prefers-reduced-motion`. The ownership of the reveal is in
 * `lib/boot.ts`.
 */
export default function BootSequence({ children }: { children: React.ReactNode }) {
  const [booting, setBooting] = useState(false);
  const { frame, degauss, burstRain, audio, onFrame } = useSystem();
  const finishedRef = useRef(false);
  // Read by the watchdog below. Held in a ref rather than named as an effect
  // dependency so that the mount effect keeps a stable identity: re-running it
  // would restrike the tube mid-sequence.
  const finishRef = useRef<() => void>(() => {});
  // Unsubscribes the sequence from the frame clock. `finish()` calls it first:
  // left running, the timeline carried on behind the revealed page and the
  // beam kept writing its line into the phosphor after a click had ended it.
  const stopFrames = useRef<() => void>(() => {});
  const lineRef = useRef<HTMLDivElement>(null);
  const coverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The pre-paint script in <head> already decided whether to boot (session +
    // reduced-motion check) and flagged <html> as .booting. Derive from that so we
    // never flip false->true after first paint (which caused the content flash).
    //
    // Nothing to disarm on the paths that fall out here: the inline script only
    // arms its failsafe on the same branch that adds the class.
    if (!document.documentElement.classList.contains(BOOTING_CLASS)) return;

    setBooting(true);
    const f = frame.current;
    // Hold the phosphor layer dark until the machine is actually up...
    f.live = 0;
    f.targetLive = 0;
    // ...and the tube itself genuinely off, not merely dim.
    f.boot = 0;
    f.bootTarget = 0;

    // The one phase a timer runs: the tube sits off, then deflection comes up
    // and the line strikes. The timeline's clock starts at the first frame
    // after this, so a strike that fires late delays the whole sequence evenly.
    let struck = false;
    const strike = window.setTimeout(() => {
      struck = true;
      frame.current.bootTarget = 1;
      audio.powerOn();
    }, BOOT.strikeMs);

    let struckAt = -1;
    // Armed below, at mount, and re-armed from the first frame the sequence
    // actually runs: a tab opened in the background gets no frames until it is
    // shown, and a boot that started late must not be cut off part-way.
    let watchdog = 0;
    let handoff = 0;
    // The beam's writer (lib/boot-beam.ts) and the page column the line widens
    // to. Measured at the strike, while the page is hidden but already laid out.
    let beam: BeamWriter = BEAM_WRITER;
    let screenBox: Box | null = null;
    // Skips a write that would change nothing, remembered per element.
    const published = new WeakMap<Element, Map<string, string>>();
    const publish = (el: Element | null, name: string, value: number) => {
      if (!el) return;
      const v = value.toFixed(4);
      let seen = published.get(el);
      if (!seen) published.set(el, (seen = new Map()));
      if (seen.get(name) !== v) {
        (el as HTMLElement).style.setProperty(name, v);
        seen.set(name, v);
      }
    };

    const unsubscribe = onFrame((time) => {
      if (!struck) return;
      if (struckAt < 0) {
        struckAt = time;
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => finishRef.current(), BOOT_WATCHDOG_MS);
        screenBox = boxOf(document.querySelector(".screen")) ?? {
          left: 0,
          top: 0,
          width: window.innerWidth,
          height: window.innerHeight,
        };
      }
      const snap = bootTimeline(BOOT, BOOT.strikeMs + (time - struckAt));

      publish(coverRef.current, "--cover", snap.cover);

      // The line: a dot in the middle of the page column, out to its edges.
      // The same line the beam lays into the phosphor below, and the line the
      // page then opens out of.
      if (screenBox) {
        const ends = bootLineEnds(snap.line, screenBox);
        publish(lineRef.current, "--line-l", ends.left);
        publish(lineRef.current, "--line-w", ends.right - ends.left);
        publish(lineRef.current, "--line", snap.line);

        const out = writeBootBeam(beam, snap, {
          now: time,
          screen: screenBox,
          vw: window.innerWidth,
          vh: window.innerHeight,
          pending: readBeam(frame.current),
        });
        beam = out.writer;
        if (out.pts) writeBeam(frame.current, out.pts, out.gain);
      }

      // The end. Dropping the overlay is a state change, and state never
      // changes inside a frame callback, so it is handed to a timeout.
      if (snap.done && !handoff) handoff = window.setTimeout(() => finishRef.current(), 0);
    });
    stopFrames.current = unsubscribe;

    // A key ends it as a click does. On the document, because the overlay
    // holds nothing focusable and the page under it is hidden, so a keydown
    // lands on the body and never passes through the overlay.
    const onKey = () => finishRef.current();
    document.addEventListener("keydown", onKey);

    // Covers the case disarming the inline failsafe opens up: this component
    // mounted, took ownership of the reveal, and then stalled part-way (no
    // frames at all: a tab that never comes back, a main thread that never
    // yields). Goes through finish() rather than stripping the class, so the
    // tube still powers on properly instead of the overlay simply vanishing.
    watchdog = window.setTimeout(() => finishRef.current(), BOOT_WATCHDOG_MS);

    // Take ownership only once the replacement is actually in place. Disarming
    // first would leave a window, however narrow, in which a throw above has cut
    // the safety net before this component armed its own.
    disarmBootFailsafe();

    return () => {
      unsubscribe();
      document.removeEventListener("keydown", onKey);
      window.clearTimeout(strike);
      window.clearTimeout(watchdog);
      window.clearTimeout(handoff);
      clearBeam(frame.current);
      // Hand ownership back. Without this, unmounting before finish() leaves
      // `booting` set with no timer anywhere: the inline failsafe is cancelled,
      // the watchdog is cleared on the line above, and the visitor is looking at
      // a blank tube with no way out but a reload. That is the same class of
      // fault as the one this file was just fixed for, and it is one that
      // removing a safety net always creates. Clicking any nav link while the
      // line is striking reaches it, since this component lives in app/page.tsx.
      // So does a render error in anything it wraps, and Fast Refresh.
      if (!finishedRef.current) {
        armBootFailsafe(BOOT_REARM_MS);
        // And never leave the tube dark behind a page that is about to be
        // shown: the same rule the arcade entrance keeps.
        frame.current.bootTarget = 1;
        frame.current.targetLive = 1;
      }
    };
  }, [frame, audio, onFrame]);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    stopFrames.current();

    try {
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      /* ignore storage errors (private mode) */
    }
    // Reveal the page and drop the overlay together, before anything that could
    // throw. These two used to be separated by the power-on flourish, so a
    // failure in the middle of it left the boot screen stranded on top of a
    // visible site: the exact symptom this file was just fixed for, reached by a
    // different route. Plain property writes on `frame` sit here too, since they
    // cannot throw and the tube should be up whatever else happens.
    const f = frame.current;
    f.bootTarget = 1;
    if (f.boot < 0.6) f.boot = 0.6;
    f.targetLive = 1;
    clearBeam(f);

    // One commit, in this task: as a plain state update the overlay waited for
    // React's next commit, behind a software-rendered frame, and outlived the
    // reveal by up to 284ms.
    document.documentElement.classList.remove(BOOTING_CLASS);
    flushSync(() => setBooting(false));

    // Decoration from here down: the degauss thump and the CRT power-on that
    // make the revealed site "switch on" rather than pop in. Wrapped because
    // nothing below is worth stranding an overlay for, and when the watchdog is
    // the caller this runs inside a setTimeout where no error boundary can catch
    // it anyway.
    try {
      degauss();
      burstRain(1400);

      const el = document.querySelector<HTMLElement>(".screen");
      const nav = document.querySelector(".nav");
      // The line struck across the middle of the viewport, so the page opens
      // out of that line, not out of the middle of a document that
      // may be three screens tall.
      if (el) el.style.transformOrigin = `50% ${window.innerHeight / 2 - el.getBoundingClientRect().top}px`;
      el?.classList.add("power-on");
      nav?.classList.add("power-on");
      window.setTimeout(() => {
        el?.classList.remove("power-on");
        nav?.classList.remove("power-on");
        if (el) el.style.transformOrigin = "";
      }, POWER_ON_MS + 60);
    } catch {
      /* the site is already up; the flourish is not worth a broken page */
    }
  }, [degauss, burstRain, frame]);

  // Written in an effect rather than during render: React may discard a render
  // under concurrent features, and writing a ref in the body is not safe there.
  useEffect(() => {
    finishRef.current = finish;
  });

  return (
    <>
      {booting && (
        <div
          className="boot ph-no-capture"
          role="status"
          aria-label="Switching on"
          onClick={finish}
        >
          <div ref={lineRef} className="boot__line" aria-hidden="true" />
          <div ref={coverRef} className="boot__cover" aria-hidden="true" />
        </div>
      )}
      {children}
    </>
  );
}
