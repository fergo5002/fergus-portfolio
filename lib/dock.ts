/**
 * The terminal window's life, kept pure so it can be tested without a DOM.
 *
 * `lib/shell.ts` says whether the terminal is open. The window needs two more
 * states than that, because it grows out of its handle and shrinks back into
 * it (`components/TermDock.tsx`): it must stay mounted while it shrinks, and
 * it must turn round if the shell opens again halfway. Under reduced motion it
 * goes straight between closed and open.
 */
export type DockPhase = "closed" | "opening" | "open" | "closing";

export function dockPhaseFor(current: DockPhase, open: boolean, reducedMotion: boolean): DockPhase {
  if (open) {
    if (reducedMotion) return "open";
    return current === "open" || current === "opening" ? current : "opening";
  }
  if (reducedMotion) return "closed";
  return current === "closed" || current === "closing" ? current : "closing";
}

/**
 * Where the window lands when a motion finishes: on the shell's word, read at
 * that moment, never on the phase the signal was created under.
 *
 * The animation's end and the backstop timer both used to say "the opening is
 * done, so open". Either could arrive just after a close had been queued and
 * leave the window open for good while the shell said closed; the other way
 * round left the shell open with no window in it. `current` is taken so the
 * call site reads as an update, and so a rule that needs it later has it.
 */
export function dockSettle(_current: DockPhase, open: boolean): DockPhase {
  return open ? "open" : "closed";
}
