# The machine: boot, motion, phosphor and the redesign surfaces

Read this before touching the boot, any animation or reveal, the shader, the effect strength, gravity, eject, the terminal's dock, hover previews, the pixel sprites, the writing figures, the `/mcp` console or the 404 card.

## The CRT premise (v4, "Phosphor")

As of v4 ("Phosphor") the site does not merely *depict* a CRT, it *behaves* like one. Every
effect derives from one premise: an electron beam painting phosphor behind glass. Scroll
velocity is beam velocity, the cursor is a magnet near the tube, a route change is a channel
change, idle time is a burn-in risk. Read
`docs/superpowers/specs/2026-08-03-phosphor-motion-system-design.md` before adding motion,
new effects must follow from that premise or they will look like unrelated tricks.

**v5 ("Mass") extends the premise from a tube to a machine.** A real CRT has three things v4
could not express, and each one is now a subsystem:

- **Memory.** Phosphor keeps glowing after the beam has gone, and a tube that has shown the
  same nav bar for ten minutes keeps a ghost of it. `PhosphorScreen` is now two passes with a
  ping-pong persistence buffer (RGB = short decay, alpha = burn-in). Nothing else may write
  light directly to the screen: emitters deposit into the sim buffer and let it decay.
- **Mass.** The page is made of objects. `lib/physics.ts` is a real rigid-body solver and
  `GravityStage` drops the live text into it. Collisions feed the same frame the shader and
  the synth read, so an impact lights the phosphor and clicks at the same instant.
- **Voice.** `lib/audio.ts` synthesises everything at runtime; there are no audio files and
  there must not be. Off by default, every method inert until enabled, and **silent at rest**:
  it had a continuous ambient bed (flyback whine, mains hum, phosphor hiss) and that turned out
  to be a drone people mute. Nothing loops now except beam noise, which is zero until you
  scroll. Do not reintroduce a resting tone.
- **Body.** `eject` pulls the camera off the glass. `lib/eject.ts` is the single definition of
  where the screen sits, because CSS scales the DOM into a rectangle that the shader draws a
  bezel around, and they have to agree to the pixel.

Spec: `docs/superpowers/specs/2026-08-04-mass-memory-voice-design.md`.

## Animation libraries and the one frame clock

From "Stack & conventions".

- **Animation libraries (changed in v4):** `lenis` (inertial scroll), `ogl` (the WebGL
  phosphor shader) and `motion` (springs). v5 added no dependencies: the physics solver and
  the synth are both hand-written, because a physics engine that ships 90 kB to drop some
  words on the floor has misjudged the trade, and every sound here has to be parameterised by
  live state rather than triggered as a sample. The previous "no libraries at all" rule is retired,
  but the spirit stands: **reach for CSS first.** Most effects here are CSS keyframes plus an
  IntersectionObserver, because a one-shot reveal gains nothing from a runtime. `motion` is
  used only for `Magnetic`, where a spring settle is genuinely hard to hand-roll.
- **One frame clock.** `SystemProvider` owns the single `requestAnimationFrame` loop; Lenis,
  the shader and the cursor trail all subscribe via `onFrame`. Never start
  another rAF loop, and never `setState` from inside a frame callback: per-frame values are
  mutated on the `frame` ref and published as CSS variables (`--scroll-v`, `--scroll-p`).

## A shader constant is not a brightness

**A shader constant is not a brightness. Never tune one without measuring the pixels.** The
persistence buffer in `PhosphorScreen.tsx` is 8-bit and clamped to 1.0 on every frame, and it
integrates about twenty frames of deposit at 60fps. The ring constants used to sit roughly fourteen
times over that ceiling, so on 2026-08-20 halving the degauss from 0.85 to 0.425 changed the picture
by about two percent while every test passed, the mutation run went fully red, and the new values
were confirmed live in the served bundle. Every signal said shipped and the flash was identical. The
numbers in that file are now solved backwards from the composite peak that lands on screen and are
deliberately not round. The way to check one is `gl.readPixels` on a strip of the canvas across the
event, comparing old against new in the same browser at the same frame rate: a grep only tells you
where a constant is, never what it looks like.

## Animate only what the visitor has not seen

**Animate only what the visitor has not seen** (2026-09-06). Hydration lands well after first
paint here, 2.5 seconds on a desktop with a real GPU and 4 on a throttled Pixel, measured with a
headed browser (a hidden tab throttles timers to one a second and measures nothing). Every
mount-time effect therefore asks `lib/navigation.ts` whether this is a late hydration of a page
already on screen. The raster pre-hide keys on `html.navigated`, added by `RouteTransition` in a
layout effect on the first in-site navigation, never on the pre-paint `html.js` flag, which used
to hold every block at opacity 0 until the JavaScript arrived. On a late hydration a block on
screen or scrolled past is revealed at once with no animation, a block still below the fold is
marked `is-unseen` and paints in when reached, and the page-title and hero scrambles do not run.
A view-triggered scramble gets the same rect check. The proof is a headed-browser timeline of
the title text from navigation start: one entry, not a flip to glyphs at 2.5 seconds.

## The boot

**The boot is a television switching on** (2026-11-29, Fergus: "shorter and like a TV opening
... how those TVs used to open in the middle and just opened up"). `lib/boot.ts` carries one
profile, `BOOT`: the tube is off for `strikeMs` (180), a line strikes as a dot in the middle of
the glass and snaps out to the page column's edges over `lineMs` (280), and `BootSequence` hands
over so the page opens out of that line (`POWER_ON_MS`, 620, the `power-on` keyframes in
`globals.css`). About a second from black to a readable page, the same on a phone and a desktop.
Until then it was a BIOS, 7.3 seconds on a desktop and 3.8 on a phone: typed header and device
lines, a memory test, a read-out of the visitor's own machine (`lib/post.ts`, deleted), the beam
tracing the mark, and a skip button. All of that is gone; a click or a key still ends the line
early. `lib/boot.test.ts` holds the floor under half a second and the whole opening under 1.2.
The ownership rules below are untouched by this.

**`booting` hides the whole site, so exactly one thing may own clearing it at any moment.** The
ownership table is in `lib/boot.ts` and it is four rows, not two. Read it before touching the boot
path. Two rules came out of getting it wrong, both of which shipped:

- **Never tune a delay to outlast the animation.** The sequence was ~430 chained `setTimeout` ticks
  until 2026-09-27 (it is now `bootTimeline`, read off the frame clock, and a tab with no frames
  is what the watchdog is for), and a hidden tab clamps each to about a second, so its wall-clock
  length was unbounded. A 4000ms
  failsafe against a 6418ms floor revealed the landing page underneath a still-typing BIOS screen
  on every first visit. The failsafe answers "did the JavaScript arrive", nothing else, and
  `BOOT_FLOOR_MS` is deliberately not an input to it.
- **Disarming a safety net means inheriting every path it covered.** `BootSequence` disarms the
  failsafe on mount and must re-arm it on unmount. Without that, clicking any nav link while the
  line is striking unmounts `BootSequence` (it lives in `app/page.tsx`) and leaves the entire site
  `visibility: hidden` until a hard reload.

`lib/boot.test.ts` executes the real inline script against a stub DOM. Its `BootSequence` greps are
a coupling check only: vitest runs in a `node` environment here, so nothing can mount the component.
If you change the boot path, delete your fix and confirm the suite goes red before trusting it.

## The September 2026 redesign: site surfaces (2026-09-26)

Fergus asked for the site to be more novel while staying understated. The rules each change
brought with it:

- **The status strip and its readouts went on 2026-11-25** (Fergus: "get rid of the bottom bar
  altogether, keeping just the terminal"). What it showed is the `status` command now, and its
  controls are terminal commands with chips on the home terminal. See "The dock" below.
- **Hover previews choose a side when they open** (`lib/preview-placement.ts`): below unless
  that runs into the terminal's handle, above unless that runs under the nav, otherwise the side
  with more room. The handle's top is the floor, not the viewport edge.
- **Gravity skips `.vh` text.** A `Range` reports a clipped word's full layout box, so
  HeroName's hidden copy of the name used to fall as whole words on top of its own letters.
  `scripts/gravity-check.mjs` drives the real switch and runs in the phone job.
- **The contact cards are pixel sprites** (`lib/pixel.ts`, `components/pixel/`): character
  grids merged into integer rectangles, drawn at a whole number of screen pixels per sprite
  pixel, two-frame boils that rest on frame 0 under reduced motion.
- **The writing index draws each piece's argument** (`lib/writing-figures.ts`): wordless SVG
  shapes, because SVG text is document text. Tests require one figure per published article.
  The row link's stretched layer sits under the text; text must be the top thing where it is
  drawn or the phone instrument counts it as unread.
- **`/mcp` leads with the server working.** A console makes real JSON-RPC calls to the
  relative `/api/mcp` and declares itself in `_meta` clientInfo as `fergusoreilly.dev-console`,
  which the endpoint's analytics read, so its calls never count as agent traffic. It keeps its
  own copy of the protocol constants, pinned to the server's by test, rather than importing
  `lib/mcp.ts` and bundling every article into the browser. Its panes have a fixed height:
  an answer arriving must not move the page.
- **A missing page is a no-signal test card** (`app/not-found.tsx`): shapes only, the requested
  path as a failed `cd`, a real heading. `scripts/not-found-check.mjs` proves the 404 and runs
  in the phone job; `scripts/phone-check.mjs` reads any 4xx document as a broken asset, so the
  page stays out of it.
- **The boot is a timeline on the one frame clock** (2026-09-27). `bootTimeline(profile, ms)` in
  `lib/boot.ts` is a pure function of elapsed time, so a slow machine lands the same line at the
  same moment in fewer frames and a returning tab catches up; `BootSequence` writes it through
  CSS variables and never starts a loop of its own. `finish()` unsubscribes from the frame clock
  before anything else: left running, the timeline carried on behind the revealed page. Since
  2026-11-29 the timeline is three phases (off, line, done) and the boot reads nothing about the
  visitor; `scripts/boot-check.mjs` drives it in a real browser.
- **The beam hook: drawing with the gun, not the page** (`lib/beam.ts`). The frame carries a
  polyline (`beamPts`, `beamCount`, `beamGain`); the sim pass deposits a capsule of energy around
  it (never burn-in) and clears it. A writer extends a path the tube has not drawn yet and never
  overwrites it, and gains come from `beamGainFor` or `beamHoldGain` so the light is the same at
  30 and 165 frames a second. Measure brightness with `gl.readPixels`, never by eye. To see the
  beam from a browser check, watch `uBeamGain` uploads, not `uBeamCount`: ogl uploads a uniform
  only when it changes, and a writer that always sends full strokes leaves the count unchanged.
  The boot's line and the screensaver both draw through it.
- **Eject is a monitor you can operate** (2026-09-27). `lib/eject.ts` is still the one geometry:
  it lays out the case, chin and hardware, the shader takes it as uniforms and `EjectHardware`
  places its real DOM controls from the same function, so they agree by construction;
  `scripts/eject-check.mjs` samples the canvas and holds the DOM screen's corners on the bezel
  within 2px. The chin carries a channel dial (a detent per route in `content/nav.ts`; you stay
  ejected), colour and contrast knobs (through `setTheme` and `setScanlines`, so they persist only
  when non-default), degauss, and power (a collapse to a line inside the glass, then the strike;
  every way out switches the tube back on). The glass never tilts: leaning shows the case's side
  and moves a light, so CSS and the shader never need to share a homography.
  `html.is-ejecting .crt__assembly` uses `overflow: clip`, not `hidden`: `hidden` makes it a
  scroll container, and a channel change's scroll-to-top then scrolled the assembly out from
  under the glass. `EjectRig` re-measures the scroll spacer whenever the page changes height. The
  way back in is the dock's "back in" pill, outside the scaled assembly, so it stays 48px; the
  chin's own controls are 44px.
- **There is no screensaver and no idle animation of any kind** (Fergus, 2026-11-25: "i dont want
  any idle animation at all, or any idle screen"). `Screensaver.tsx`, `lib/lissajous.ts` and
  `scripts/saver-check.mjs` are gone. Burn-in under static content is the phosphor's memory, not
  an idle state, and stays.
- **The experience log's marker, short hash and `(HEAD -> main)` are drawn by CSS**
  (`lib/commit-hash.ts` feeds a `--hash` property). The old `● commit` was a text node in front
  of every entry.

## Quieter by a quarter, and the dock (2026-11-25)

**Every ambient effect runs at 64% (`EFFECT_STRENGTH` in `lib/system.ts`, `--fx` in
`globals.css`).** Fergus found them hard on the eyes and asked for them toned down by 25%, then
by a further 15% on 2026-11-29 (0.75 times 0.85). One
number, read in both places: the shader bakes it in as `FX` and scales the pointer glow and
ripple, the hum, the chromatic split, the scanlines and the rain by it; the stylesheet multiplies
the glow, scanlines, vignette, flicker and glass alphas by `--fx`. Change both together. It scales
strength, not geometry or timing, so nothing moves differently, it just shows less.

**The status bar became a dock.** `components/TermDock.tsx` is one 48px handle in the bottom
right (`$_` drawn in CSS, the word "terminal" sliding out on hover) that grows the terminal out
of itself as a Mac-style window: a genie of `transform` plus `clip-path` from the handle's centre,
420ms in and 320ms out, under `no-preference` only. `lib/dock.ts` is the pure phase machine
(closed, opening, open, closing), so the window stays mounted through its closing animation and
is `inert` while it plays. The traffic lights are hollow phosphor at rest and Mac colours on hover:
close and minimise both minimise, zoom fills the screen. While gravity or eject is on, a pill
beside the handle offers the way back ("restore page", "back in"), and nowhere else does.
`.screen` keeps `--dock-clear` at the bottom so the last line of every page clears the handle.

## A tube that starves the page steps down (2026-11-28)

Measured in a two-core Linux container with no graphics card, the machine CI runs on: the
full-screen shader drew three to five frames a second, every frame a long task, and timers
arrived four to eight seconds late. That was true before and after the 25 November release. It
only showed then because the dock and the hold door are timed: a three-second hold took eleven
seconds and the terminal took six to open, and the `phone` job failed four runs in five.

`lib/tube-load.ts` holds the rule, and it convicts only on evidence, because a slow page is not
proof the tube is why. After eight frames in a row a tenth of a second or more apart,
`PhosphorScreen` stops drawing for a second and watches the page's frames. If they come back
quick without it, the tube was the cause and it steps down once, for the life of the page: half
its own pixel ratio (a quarter of the pixels), a draw every 500 ms, the phone shader. If they stay
slow it was something else (a route change, a game), it goes back to drawing and does not ask
again for ten seconds. Same container, same pages, after: 60 frames a second for the page, no
long tasks, timers 120 ms late.

Known and left: a starved tube draws twice a second, so gravity impacts (340 ms) and the boot
beam's eight-point path can fall between draws, and the ejected monitor's drawn case moves in
half-second steps behind its CSS controls. The page working beats those on a machine that slow.

Three races the same trails showed, fixed with it:

- The dock settled on the phase its signal was created under. `dockSettle` in `lib/dock.ts` now
  takes the shell's word at that moment, so a late "opening is done" cannot reopen a closed window.
- The arcade door opens on a release after the full hold as well as on the timer
  (`holdCompleted` in `content/nav.ts`): on a stalled page either can come first.
- The arcade room listens for Back from a layout effect, so it is listening as soon as it is in
  the document.

To reproduce a CI-only failure, run the build and the check in
`mcr.microsoft.com/playwright:<version>-noble` with `--cpus=2`. A Mac passes every time.

