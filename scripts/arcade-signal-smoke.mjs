/**
 * Dead Signal's smoke, shared by the arcade checks: prove through the room's
 * real input that moving is what fires, and that standing still does not.
 *
 * The canvas is opaque to a script and there are no test hooks in the room,
 * so this reads the hidden status line the room writes about once a second
 * ("N points. wave N. hull N of 3."). It moves left and right in turns until
 * a kill scores, then lets go of everything and requires the score to hold
 * while it stands still, after a settle for shots already in flight.
 *
 * Headless browsers render the tube in software and game time runs at a third
 * to a quarter of wall time there, so the waits are in wall seconds and
 * generous. It never calls `.focus()`: the key or tap that started the run
 * must already have put focus where it belongs.
 */
import { statusPoints } from "./arcade-panic-smoke.mjs";

/** Hold a direction for `ms` through the keyboard, or through the on-screen pad on a touch screen. */
async function hold(page, direction, ms, touch) {
  if (!touch) {
    const key = { left: "ArrowLeft", right: "ArrowRight" }[direction];
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
    return;
  }
  const button = page.locator(".arcade-dpad").getByRole("button", { name: direction === "left" ? "←" : "→", exact: true });
  const box = await button.boundingBox();
  if (!box) throw new Error("signal smoke: the direction pad is not on screen");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

/** Moves until a kill scores; returns the points. Throws with what it read if nothing scores in `seconds`. */
export async function moveUntilScored(page, { touch = false, seconds = 45 } = {}) {
  const deadline = Date.now() + seconds * 1000;
  let turn = 0, points = null;
  while (Date.now() < deadline) {
    await hold(page, turn++ % 2 ? "left" : "right", 700, touch);
    points = await statusPoints(page);
    if (points > 0) return points;
  }
  throw new Error(`signal smoke: moved for ${seconds}s and scored nothing (status points: ${points})`);
}

/**
 * Stands still and requires the score not to move: the beam is dark. Returns the score it held at.
 *
 * Judged by how long the score held while the run was in play, not by fixed
 * waits. Until 2026-11-28 this stood still for eleven wall seconds or more,
 * which a software-rendered page survived only because the game ran in slow
 * motion there. Once the tube stopped starving the page (lib/tube-load.ts) the
 * game ran at its real speed in CI, where a still player keeps a full hull for
 * seven seconds and is dead by eleven (measured), so the old waits outlived
 * the run. A shot already in flight may still land after letting go (25 to 50,
 * 2026-09-27); that restarts the hold. A beam that really fires while standing
 * still keeps scoring and never holds.
 */
export async function stillScoresNothing(page, { hold = 8000, enough = 3000, cap = 30_000, poll = 500 } = {}) {
  const read = () =>
    page.evaluate(() => ({
      phase: document.querySelector(".arcade-play")?.dataset.phase ?? null,
      paused: !!document.querySelector(".arcade-pause"),
      status: document.querySelector(".arcade-play [role=status], .arcade-play [aria-live]")?.textContent?.trim() ?? null,
      focus: document.activeElement ? `${document.activeElement.tagName}.${document.activeElement.className}` : null,
    }));
  const first = await read();
  // A run that has ended or paused also scores nothing, and would pass for a
  // dark beam, so only time in play counts (code review, 2026-09-27).
  if (first.phase !== "play" || first.paused) throw new Error("signal smoke: the run was not in play before the still watch, so it proves nothing");
  let last = await statusPoints(page);
  if (last === null) throw new Error("signal smoke: the status line has no points to read");
  let heldSince = Date.now();
  const until = heldSince + cap;
  for (;;) {
    await page.waitForTimeout(poll);
    const seen = await read();
    const held = Date.now() - heldSince;
    if (seen.paused) throw new Error(`signal smoke: the run paused during the still watch, so it proves nothing (${JSON.stringify(seen)})`);
    if (seen.phase !== "play") {
      // Standing still loses in the end. The score having held for long
      // enough in play before that is the proof; less is not.
      if (held >= enough) return last;
      throw new Error(`signal smoke: the run ended ${held} ms into the still watch, too soon to prove anything (${JSON.stringify(seen)})`);
    }
    const now = await statusPoints(page);
    if (now === null) throw new Error("signal smoke: the status line has no points to read");
    if (now !== last) { last = now; heldSince = Date.now(); }
    else if (held >= hold) return last;
    if (Date.now() > until) throw new Error(`signal smoke: still scoring after ${cap / 1000}s of standing still (at ${last}), so the beam fires without a move`);
  }
}
