/**
 * FergusOS system bus: the shared state every animated layer reads from.
 *
 * Split deliberately in two:
 *
 *  - `SystemFrame` is mutated in place, sixty times a second, and NEVER lives in
 *    React state. The shader, cursor trail and status bar read it straight off a
 *    ref during their own frame callback, so a fast scroll costs zero re-renders.
 *  - `SystemSettings` are the discrete, user-facing switches (theme, CRT on/off,
 *    scanline intensity). These change rarely and do live in React state, because
 *    they need to re-render chrome and rewrite CSS variables.
 */

export type Theme = "green" | "amber" | "ice";

export const THEMES: Theme[] = ["green", "amber", "ice"];

export function isTheme(value: string): value is Theme {
  return (THEMES as string[]).includes(value);
}

/**
 * How strong the always-on screen effects are, as a fraction of the levels they
 * were tuned at in v4 and v5: the scanlines, the rain behind the page, the
 * mains hum band, the pointer's ripple, the chromatic split, the text glow, the
 * flicker, the vignette and the glass sheen. Fergus asked for all of them a
 * quarter quieter on 2026-11-25 ("a little distracting on the eyes and can make
 * it hard to read"). One number, read by the shader here and mirrored by `--fx`
 * in globals.css, so the next adjustment is one line in each. Things a visitor
 * sets off on purpose (degauss, a tap, gravity, eject, the boot) are not scaled.
 * Down again by 15% on 2026-11-29, at his word (0.75 * 0.85, rounded to 0.64).
 */
export const EFFECT_STRENGTH = 0.64;

/**
 * Phosphor colour per theme, as linear-ish 0..1 RGB for the shader. Kept in sync
 * with the `html[data-theme]` blocks in globals.css by eye: these feed the WebGL
 * layer, those feed the DOM.
 */
export const THEME_PHOSPHOR: Record<Theme, [number, number, number]> = {
  green: [0.2, 1.0, 0.4],
  amber: [1.0, 0.66, 0.18],
  ice: [0.55, 0.87, 1.0],
};

/**
 * A collision worth lighting up and making a noise about, in viewport 0..1
 * space. `at` is a `performance.now()` stamp: impacts are kept for a few
 * hundred milliseconds and faded out rather than existing for exactly one
 * frame, because a 16ms flash is not a flash, it is a dropped frame.
 */
export type FrameImpact = { x: number; y: number; energy: number; at: number };

/** How long an impact keeps glowing. */
export const IMPACT_LIFETIME_MS = 340;

/** An impact's remaining brightness, 1 at the moment of contact. */
export function impactFalloff(ageMs: number): number {
  if (ageMs <= 0) return 1;
  if (ageMs >= IMPACT_LIFETIME_MS) return 0;
  return Math.exp(-ageMs / 130) * (1 - ageMs / IMPACT_LIFETIME_MS);
}

/** How many impacts the shader is willing to light in one frame. */
export const MAX_FRAME_IMPACTS = 6;

/**
 * How many points of beam path the sim pass reads in one frame: enough for a
 * frame's sweep to turn several corners, few enough to loop over per pixel.
 * `lib/beam.ts` is the only thing that should write the beam fields.
 */
export const MAX_BEAM_POINTS = 8;

/** Per-frame values. Mutated in place; never cloned, never set into state. */
export type SystemFrame = {
  /** Pointer in 0..1 viewport space. */
  pointerX: number;
  pointerY: number;
  /** 1 while the pointer is over the page, easing to 0 when it leaves. */
  pointerActive: number;
  /** What `pointerActive` is easing towards. Set by the pointer listeners. */
  pointerTargetActive: number;
  /** Smoothed scroll speed, normalised so ordinary scrolling sits near 0..1. */
  scrollVelocity: number;
  /** 0..1 down the document. */
  scrollProgress: number;
  /** performance.now() of the last degauss pulse, or -Infinity when idle. */
  degaussAt: number;
  /** performance.now() of the last tap, or -Infinity when idle. */
  tapAt: number;
  /** Where that tap landed, in 0..1 viewport space. */
  tapX: number;
  tapY: number;
  /** 1 while a finger is held down. Distinct from `pointerActive`, which a mouse
   *  raises merely by existing: on touch there is no hover, so "is the user
   *  touching the glass right now" is its own signal. */
  touchDown: number;
  /** performance.now() until which digital rain is boosted to full. */
  rainBoostUntil: number;
  /** 0 while booting, 1 once the desktop is live. Fades the shader in. */
  live: number;
  /** What `live` is easing towards. Driven by the boot sequence. */
  targetLive: number;
  /** Rolling frames-per-second estimate, for the status bar. */
  fps: number;
  /** ms since the system booted, for uptime readouts. */
  uptimeMs: number;

  /** 0 (against the glass) to 1 (across the room). Eased towards `ejectTarget`. */
  eject: number;
  ejectTarget: number;
  /** 0..1 blend into physics mode. Dims the tube and arms the impact lights. */
  gravity: number;
  gravityTarget: number;
  /**
   * The most recent collisions, in viewport 0..1 space. Written by the physics
   * stage and read by the shader and the audio engine in the same frame, which
   * is why it lives on the frame rather than in either of them: a word landing
   * has to flash the phosphor and click at the same instant or it reads as two
   * unrelated effects.
   */
  impacts: FrameImpact[];
  /** 0..1 power-on ramp, driving the shader's turn-on line and vertical roll. */
  boot: number;
  bootTarget: number;
  /**
   * The electron beam, for anything that draws with it rather than with the
   * page: the polyline it swept since the phosphor last read it, as flat x,y
   * pairs in 0..1 viewport space with y down (`MAX_BEAM_POINTS` pairs), how many
   * of those points are live (0 is off), and how much light to lay down along
   * them this time, frame-rate normalisation already applied. The sim pass
   * deposits a capsule of energy along the path and then clears it, so it
   * decays like every other emitter. Write it through `lib/beam.ts`.
   */
  beamPts: number[];
  beamCount: number;
  beamGain: number;
};

export function createSystemFrame(): SystemFrame {
  return {
    pointerX: 0.5,
    pointerY: 0.5,
    pointerActive: 0,
    pointerTargetActive: 0,
    scrollVelocity: 0,
    scrollProgress: 0,
    degaussAt: -Infinity,
    tapAt: -Infinity,
    tapX: 0.5,
    tapY: 0.5,
    touchDown: 0,
    rainBoostUntil: -Infinity,
    live: 1,
    targetLive: 1,
    fps: 60,
    uptimeMs: 0,
    eject: 0,
    ejectTarget: 0,
    gravity: 0,
    gravityTarget: 0,
    impacts: [],
    boot: 1,
    bootTarget: 1,
    beamPts: new Array(MAX_BEAM_POINTS * 2).fill(0),
    beamCount: 0,
    beamGain: 0,
  };
}

/**
 * Record a collision for this frame, keeping only the loudest.
 *
 * A collapsing pile produces far more contacts than there are uniform slots in
 * the shader, and taking the first six would light whichever ones the solver
 * happened to visit first rather than the ones a person would notice.
 */
export function pushImpact(frame: SystemFrame, impact: FrameImpact): void {
  const list = frame.impacts;
  if (list.length < MAX_FRAME_IMPACTS) {
    list.push(impact);
    return;
  }
  let weakest = 0;
  for (let i = 1; i < list.length; i++) {
    if (list[i].energy < list[weakest].energy) weakest = i;
  }
  if (impact.energy > list[weakest].energy) list[weakest] = impact;
}

export type SystemSettings = {
  theme: Theme;
  /** Master switch for the CRT illusion (scanlines, shader, curvature). */
  crtEnabled: boolean;
  /** 0..1 scanline/mask intensity. */
  scanlines: number;
  /**
   * Whether the tube is allowed to make noise. Always starts false on a fresh
   * visitor: every browser blocks audio before a gesture anyway, and a site
   * that starts humming at someone in an open-plan office has misjudged the
   * room. Persisted, so anyone who turns it on gets it back next time.
   */
  audio: boolean;
};

export const DEFAULT_SETTINGS: SystemSettings = {
  theme: "green",
  crtEnabled: true,
  scanlines: 0.55,
  audio: false,
};

export const SETTINGS_KEY = "fergusos_settings";

/**
 * Read persisted settings. Tolerates absent, malformed, or partial storage,
 * anything unreadable falls back to defaults rather than throwing.
 */
export function loadSettings(): SystemSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<SystemSettings>;
    return {
      theme: typeof parsed.theme === "string" && isTheme(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
      crtEnabled: typeof parsed.crtEnabled === "boolean" ? parsed.crtEnabled : DEFAULT_SETTINGS.crtEnabled,
      scanlines:
        typeof parsed.scanlines === "number" && Number.isFinite(parsed.scanlines)
          ? Math.min(1, Math.max(0, parsed.scanlines))
          : DEFAULT_SETTINGS.scanlines,
      audio: typeof parsed.audio === "boolean" ? parsed.audio : DEFAULT_SETTINGS.audio,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** The two members `saveSettings` uses, so a test can hand it a Map. */
export type SettingsStorage = Pick<Storage, "setItem" | "removeItem">;

/**
 * True when nothing differs from `DEFAULT_SETTINGS`, field by field.
 *
 * The fields are read off `DEFAULT_SETTINGS` rather than typed out. This
 * function decides whether `saveSettings` writes the key or removes it, so a
 * hand-written list that fell one field behind would tell a visitor who had
 * changed only the new field that they had changed nothing, and delete what
 * they saved. A list cannot fall behind if there is no list.
 */
export function isDefaultSettings(s: SystemSettings): boolean {
  const keys = Object.keys(DEFAULT_SETTINGS) as (keyof SystemSettings)[];
  return keys.every((k) => s[k] === DEFAULT_SETTINGS[k]);
}

/**
 * Persist the settings, or unpersist them. A visitor who has changed nothing
 * has saved nothing, and the site writes nothing for them: the key exists only
 * while something differs from the defaults. That is what lets `forget` mean
 * what it says across a reload, and it is the rule in AGENTS.md ("What the
 * site may keep").
 */
export function saveSettings(settings: SystemSettings, storage?: SettingsStorage): void {
  const target = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
  if (!target) return;
  try {
    if (isDefaultSettings(settings)) target.removeItem(SETTINGS_KEY);
    else target.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode / quota: the site works fine unpersisted */
  }
}

/** Format a duration the way `uptime` would. */
export function formatUptime(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * Render scroll position as a fake memory address, so the status bar reads like
 * a debugger rather than a progress percentage.
 */
export function memoryAddress(progress: number): string {
  const clamped = Math.min(1, Math.max(0, progress));
  const addr = Math.floor(clamped * 0xfffff) + 0x400000;
  return `0x${addr.toString(16).toUpperCase().padStart(8, "0")}`;
}

/**
 * The fraction a per-frame ease `x += (t - x) * k` should move over `dtMs`, so
 * that it means the same at any refresh rate: `k` itself at the 60Hz reference,
 * and two half-length frames together move exactly as far as one. A bare `k`
 * per frame eases twice as fast at 120Hz as at 60.
 */
export function easeFactor(k: number, dtMs: number): number {
  if (!(dtMs > 0)) return 0;
  return 1 - Math.pow(1 - k, dtMs / (1000 / 60));
}

/**
 * The working directory as the phone status bar shows it.
 *
 * The bar has about 90px for this once the brand, three 44px controls and the
 * prompt have taken theirs, and a long article slug ellipsised from the right
 * read "~…" on 2026-09-06: no information at all. The last segment is the one
 * that says where you are, so a deeper path keeps that and says what it
 * dropped. The desktop bar has the room and shows the whole path.
 */
export function shortPwd(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return "~";
  if (parts.length === 1) return `~/${parts[0]}`;
  return `~/…/${parts[parts.length - 1]}`;
}
