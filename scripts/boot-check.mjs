/**
 * The cold boot in a real browser: the line, who owns the reveal, a click
 * part-way, and the beam stopping with the overlay.
 *
 * Since 2026-11-29 the boot is a television switching on (lib/boot.ts): the
 * tube sits off, a line strikes across the middle of the page column and
 * widens to its edges, and the page opens out of it. There is no text and no
 * phase in the DOM any more, so this watches what `BootSequence` writes: the
 * overlay's presence, `--line` and `--line-w` on `.boot__line`, and
 * `html.booting`. Every browser context is fresh, so there is no
 * `fergusos_booted` in session storage and the page boots cold, and every tab
 * is brought to the front first, because a hidden tab gets no frames and would
 * only measure the watchdog.
 *
 * The boot reads nothing about the visitor any more, so the PostHog ingest
 * capture, the forced core count and time zone and the paused-clock
 * photographs went with the BIOS. So did the beam's pixel measurement: it read
 * a column across the mark's caret, and there is no mark. The beam is still
 * checked through the shader's own `uBeamCount` uploads (it must stop when the
 * overlay goes).
 *
 *   REVISION_BASE=http://localhost:3233 node scripts/boot-check.mjs
 *     [--only chromium|webkit] [--out dir] [--gpu]
 *
 * `--gpu` asks headless Chromium for the machine's GPU (ANGLE on D3D11) rather
 * than SwiftShader. The old flags `--no-ingest`, `--no-beam` and `--no-shots`
 * are accepted and do nothing, so an older CI line still runs.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, devices, webkit } from "playwright";

const base = process.env.REVISION_BASE || "http://localhost:3000";
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const only = option("--only", "");
const out = option("--out", ".revision-check/boot");
const gpu = args.includes("--gpu");
await mkdir(out, { recursive: true });

/**
 * From overlay mount to the page revealed. The timeline is 460ms plus frame
 * scheduling; this is a generous ceiling for a GPU-less CI runner, and the
 * measured figure is what the report records.
 */
const BOOT_CEILING_MS = 5000;

const results = [];
let failed = 0;
const pass = (engine, label, evidence) => {
  results.push({ engine, label, ok: true, evidence });
  console.log(`PASS ${engine}: ${label}${evidence === undefined ? "" : ` ${JSON.stringify(evidence)}`}`);
};
const fail = (engine, label, error) => {
  failed++;
  results.push({ engine, label, ok: false, error: String(error?.stack || error) });
  console.log(`FAIL ${engine}: ${label}\n  ${String(error?.message || error)}`);
};
async function step(engine, label, fn) {
  try {
    const evidence = await fn();
    pass(engine, label, evidence);
  } catch (error) {
    fail(engine, label, error);
  }
}

/** Records the line's every published value, and when `booting` and the overlay went. */
function watcher() {
  const s = (window.__boot = {
    started: null,
    bootingWhenMounted: null,
    line: [],
    lineAtClick: null,
    overlayAtClick: null,
    clickAt: null,
    revealedAt: null,
    finished: null,
    bootingAtEnd: null,
    sameCommit: false,
    column: null,
  });
  const readLine = () => {
    const el = document.querySelector(".boot__line");
    if (!el) return null;
    const v = el.style.getPropertyValue("--line");
    if (v === "") return null;
    return { line: Number(v), width: Number(el.style.getPropertyValue("--line-w")) };
  };
  // A click's latency, measured from the click the page receives rather than
  // from when the driver started trying to click. Capture phase, so it runs
  // before the overlay's own handler finishes the boot.
  document.addEventListener(
    "click",
    () => {
      if (s.clickAt !== null) return;
      s.clickAt = performance.now();
      s.overlayAtClick = !!document.querySelector(".boot");
      s.lineAtClick = readLine()?.line ?? 0;
    },
    true,
  );
  const sample = () => {
    const boot = document.querySelector(".boot");
    const booting = document.documentElement.classList.contains("booting");
    if (boot) {
      if (s.started === null) {
        s.started = performance.now();
        s.bootingWhenMounted = booting;
      }
      const l = readLine();
      const last = s.line[s.line.length - 1];
      if (l && (!last || last.line !== l.line || last.width !== l.width)) {
        s.line.push({ t: Math.round(performance.now() - s.started), ...l });
      }
      const screen = document.querySelector(".screen")?.getBoundingClientRect();
      if (screen && screen.width > 0) s.column = screen.width;
      if (!booting && s.revealedAt === null) s.revealedAt = performance.now();
    } else if (s.started !== null && s.finished === null) {
      s.finished = performance.now();
      s.bootingAtEnd = booting;
      // finish() reveals the page and drops the overlay in one synchronous
      // commit (flushSync), so both usually arrive in the same mutation batch:
      // the reveal is then the same instant as the drop.
      if (!booting && s.revealedAt === null) {
        s.revealedAt = s.finished;
        s.sameCommit = true;
      }
    }
  };
  new MutationObserver(sample).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style"],
  });
}

async function newPage(engine, extra = {}) {
  const browser =
    engine === "webkit"
      ? await webkit.launch()
      : await chromium.launch(gpu ? { args: ["--enable-gpu", "--use-angle=d3d11", "--ignore-gpu-blocklist"] } : {});
  const device = engine === "webkit" ? { ...devices["iPhone 13"] } : { viewport: { width: 1440, height: 900 } };
  const context = await browser.newContext({ ...device, reducedMotion: "no-preference", ...extra });
  await context.addInitScript(watcher);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { browser, context, page, errors };
}

const bootState = (page) =>
  page
    .evaluate(() => ({
      overlay: !!document.querySelector(".boot"),
      booting: document.documentElement.classList.contains("booting"),
      started: window.__boot?.started ?? null,
      finished: window.__boot?.finished ?? null,
      lastLine: window.__boot?.line.at(-1) ?? null,
      visibility: document.visibilityState,
    }))
    .catch((e) => String(e));
/** A labelled wait: on a timeout, says what it was waiting for and where the boot was. */
async function waitFor(page, label, fn, arg, timeout = 25_000) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 16 });
  } catch (error) {
    throw new Error(`timed out waiting for ${label}: ${JSON.stringify(await bootState(page))}`, { cause: error });
  }
}

/** Where to click or tap on the overlay, well inside it. */
const poke = (engine, page) => (engine === "webkit" ? page.touchscreen.tap(195, 120) : page.mouse.click(720, 200));

async function coldBoot(engine) {
  const { page, browser, errors } = await newPage(engine);
  try {
    await page.goto(base + "/", { waitUntil: "commit" });
    await page.bringToFront();

    await step(engine, "the tab is in front, so the frame clock runs", async () => {
      const state = await page.evaluate(() => document.visibilityState);
      assert.equal(state, "visible");
      return state;
    });

    await waitFor(page, "the overlay to go", () => window.__boot.finished !== null, undefined, 40_000);
    const boot = await page.evaluate(() => window.__boot);

    await step(engine, "the line widens from a dot to the page column and never goes back", async () => {
      const values = boot.line;
      assert.ok(values.length >= 2, `INSTRUMENT DEGRADED, not a result: only ${values.length} line value(s) seen: ${JSON.stringify(values)}`);
      const first = values[0];
      const last = values[values.length - 1];
      // The first frame after the strike starts the timeline's clock, so the
      // first value published is the dot.
      assert.ok(first.line < 0.1, `the line started at ${first.line}, not a dot`);
      for (let i = 1; i < values.length; i++) {
        assert.ok(values[i].line >= values[i - 1].line, `the line went back: ${JSON.stringify(values)}`);
        assert.ok(values[i].width >= values[i - 1].width - 0.01, `the line narrowed: ${JSON.stringify(values)}`);
      }
      assert.equal(last.line, 1, `the line ended at ${last.line}, not full width`);
      assert.ok(boot.column > 0, "the page column was never measured");
      assert.ok(Math.abs(last.width - boot.column) <= 1, `the line ended ${last.width}px wide; the column is ${boot.column}px`);
      return { samples: values.length, first: first.line, lastWidth: Math.round(last.width), column: Math.round(boot.column) };
    });

    await step(engine, "html.booting holds until the overlay goes, and they go together", async () => {
      assert.equal(boot.bootingWhenMounted, true, "the page was not hidden when the overlay mounted");
      assert.notEqual(boot.revealedAt, null, "booting was never seen removed, or the watcher missed it");
      // finish() removes the class and drops the overlay in one synchronous
      // commit. Before it did (2026-09-27) the overlay left at React's next
      // commit, behind a software-rendered frame, and outlived the reveal by
      // up to 284ms under load.
      const gap = boot.finished - boot.revealedAt;
      assert.ok(gap < 250, `overlay outlived the reveal by ${Math.round(gap)}ms`);
      assert.equal(boot.bootingAtEnd, false);
      return { overlayGoneAfterMs: Math.round(gap), sameCommit: Boolean(boot.sameCommit) };
    });

    await step(engine, `from overlay mount to the page revealed is under ${BOOT_CEILING_MS}ms`, async () => {
      const ms = Math.round(boot.revealedAt - boot.started);
      assert.ok(ms < BOOT_CEILING_MS, `the boot took ${ms}ms`);
      return { bootMs: ms };
    });

    await step(engine, "the page is fully visible afterwards", async () => {
      // Once the 680ms power-on flourish has finished with the page.
      await waitFor(page, "the power-on flourish to end", () => !document.querySelector(".power-on"), undefined, 5000);
      const state = await page.evaluate(() => ({
        booting: document.documentElement.classList.contains("booting"),
        overlay: !!document.querySelector(".boot"),
        screen: getComputedStyle(document.querySelector(".screen")).visibility,
        nav: getComputedStyle(document.querySelector(".nav")).visibility,
        status: getComputedStyle(document.querySelector(".term-dock")).visibility,
        powerOn: !!document.querySelector(".power-on"),
        origin: document.querySelector(".screen").style.transformOrigin,
        marker: sessionStorage.getItem("fergusos_booted"),
      }));
      assert.deepEqual(state, {
        booting: false,
        overlay: false,
        screen: "visible",
        nav: "visible",
        status: "visible",
        powerOn: false,
        origin: "",
        marker: "1",
      });
      await page.locator("h1.hero__name").waitFor({ state: "visible" });
      return state;
    });

    await step(engine, "a second visit in the same session does not boot again", async () => {
      await page.goto(base + "/", { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      const state = await page.evaluate(() => ({
        booting: document.documentElement.classList.contains("booting"),
        overlaySeen: window.__boot.started !== null,
      }));
      assert.deepEqual(state, { booting: false, overlaySeen: false });
      return state;
    });

    await step(engine, "no page errors", async () => {
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
  }
}

async function clickPartWay(engine) {
  const { page, browser, errors } = await newPage(engine);
  try {
    await page.goto(base + "/", { waitUntil: "commit" });
    await page.bringToFront();
    // As soon as the overlay is there: the whole timeline is under half a
    // second, so any later and the click would find nothing to end.
    await page.locator(".boot").waitFor({ state: "attached" });
    await poke(engine, page);
    await page.locator(".boot").waitFor({ state: "detached", timeout: 3000 });

    await step(engine, "a click part-way ends it at once", async () => {
      const state = await page.evaluate(() => ({
        booting: document.documentElement.classList.contains("booting"),
        overlay: !!document.querySelector(".boot"),
        screen: getComputedStyle(document.querySelector(".screen")).visibility,
        overlayAtClick: window.__boot.overlayAtClick,
        lineAtClick: window.__boot.lineAtClick,
        clickToGoneMs: Math.round(window.__boot.finished - window.__boot.clickAt),
      }));
      // The instrument first: a click that landed after the boot had ended on
      // its own tests nothing.
      assert.equal(state.overlayAtClick, true, `INSTRUMENT DEGRADED, not a result: the click landed after the overlay had gone`);
      assert.ok(state.lineAtClick < 1, `INSTRUMENT DEGRADED, not a result: the line was already full width at the click`);
      assert.equal(state.booting, false);
      assert.equal(state.overlay, false);
      assert.equal(state.screen, "visible");
      assert.ok(state.clickToGoneMs < 250, `the overlay outlived the click by ${state.clickToGoneMs}ms`);
      await page.locator("h1.hero__name").waitFor({ state: "visible" });
      return { lineAtClick: state.lineAtClick, clickToGoneMs: state.clickToGoneMs };
    });

    await step(engine, "no page errors after a click part-way", async () => {
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
  }
}

/**
 * The beam must stop when the overlay goes.
 *
 * Found 2026-09-27: `finish()` dropped the overlay but left the boot's frame
 * callback subscribed, so the timeline ran on behind the revealed page and the
 * beam kept drawing into the phosphor after a skip. Watched here through the
 * shader's own `uBeamCount` uploads, the one path the beam reaches the tube
 * by, with the overlay's presence recorded at each upload. The click is sent
 * once the beam is seen drawing the line; on a slow machine it can land after
 * the boot has ended on its own, which is reported, and the beam must stop
 * either way.
 */
async function beamStopsWithOverlay(engine) {
  const { page, browser, errors } = await newPage(engine);
  try {
    await page.addInitScript(() => {
      const log = (window.__beamUploads = []);
      const names = new WeakMap();
      for (const Type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
        if (!Type) continue;
        const proto = Type.prototype;
        const location = proto.getUniformLocation;
        const uniform1f = proto.uniform1f;
        proto.getUniformLocation = function (program, name) {
          const result = location.call(this, program, name);
          if (result) names.set(result, name);
          return result;
        };
        proto.uniform1f = function (where, value) {
          if (names.get(where) === "uBeamCount") log.push({ t: performance.now(), value, overlay: !!document.querySelector(".boot") });
          return uniform1f.call(this, where, value);
        };
      }
    });
    await page.goto(base + "/", { waitUntil: "commit" });
    await page.bringToFront();
    // No wait for the beam itself: the line lasts 280ms, and a tube that has
    // stepped down on a software renderer draws twice a second, so it may
    // never upload a beam while the overlay is up. Waiting for one here threw
    // outside a step and took the rest of the run with it (code review,
    // 2026-11-29). The boot runs to its own end and the step below says
    // whether a beam was seen.
    await waitFor(page, "the overlay to go", () => window.__boot.finished !== null, undefined, 25_000);
    const goneAt = await page.evaluate(() => window.__boot.finished);
    await page.waitForTimeout(1500);
    await step(engine, "the beam stops when the overlay goes", async () => {
      const r = await page.evaluate((goneAt) => {
        const all = window.__beamUploads;
        return {
          beamSeenBefore: all.some((u) => u.t <= goneAt && u.value > 0),
          endedByClick: window.__boot.overlayAtClick === true,
          litAfter: all.filter((u) => u.t > goneAt && u.value > 0).map((u) => ({ ms: Math.round(u.t - goneAt), points: u.value })),
        };
      }, goneAt);
      assert.deepEqual(r.litAfter, [], "the beam kept drawing after the overlay went");
      // Not seeing a beam at all is a limit of this renderer, not a result:
      // said in the output, and never a failure.
      return r.beamSeenBefore
        ? { beamSeen: true, endedByClick: r.endedByClick }
        : { beamSeen: false, note: "INSTRUMENT DEGRADED: no beam upload inside the line on this renderer, so only 'nothing after' was checked" };
    });
    await step(engine, "no page errors while the beam draws", async () => {
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
  }
}

async function reducedMotion(engine) {
  const { page, browser } = await newPage(engine, { reducedMotion: "reduce" });
  try {
    await page.goto(base + "/", { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    await step(engine, "never boots under reduced motion", async () => {
      const state = await page.evaluate(() => ({
        booting: document.documentElement.classList.contains("booting"),
        overlaySeen: window.__boot.started !== null,
      }));
      assert.deepEqual(state, { booting: false, overlaySeen: false });
      return state;
    });
  } finally {
    await browser.close();
  }
}

const engines = only ? [only] : ["chromium", "webkit"];

await step("server", "the old boot's words are not in the server HTML", async () => {
  // The BIOS typed these on the client only. It is gone, and nothing of it may
  // come back into a crawler's text. (The page's own JSON-LD does name
  // tighsauna.com, which is why the probe is the mount path and not the bare
  // word.)
  const html = await (await fetch(base + "/")).text();
  const words = [
    "FergusOS BIOS",
    "BIOS v",
    "CPU: Trinity",
    "/dev/ambition",
    "/usr/tighsauna",
    "personality.dll",
    "Memory Test",
    "Host CPU",
    "Host locale",
    "caffeine reserves",
    "skip &gt;",
  ];
  for (const word of words) assert.ok(!html.includes(word), `server HTML contains ${word}`);
  return html.length;
});

for (const engine of engines) {
  await coldBoot(engine);
  await clickPartWay(engine);
  await beamStopsWithOverlay(engine);
  await reducedMotion(engine);
}

await writeFile(join(out, "report.json"), JSON.stringify({ base, gpu, results }, null, 2));
console.log(`\n${results.length - failed}/${results.length} checks passed${gpu ? " (GPU)" : " (software WebGL where headless)"}.`);
process.exitCode = failed ? 1 : 0;
