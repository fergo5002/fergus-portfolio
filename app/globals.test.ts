import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contrast guard for the reading surfaces.
 *
 * AGENTS.md calls 4.5:1 non-negotiable, and this site has three phosphor themes
 * that a visitor can switch between from its own terminal (`theme amber`). It is
 * therefore not enough for the default theme to pass: a rule written against the
 * green palette can be comfortably legible and then fail the moment somebody
 * types four characters.
 *
 * That is exactly what happened. The article body copy shipped on
 * `--green-faint`, the base colour at 0.55 alpha, which measures 4.88 on green
 * but 3.95 on amber and 4.47 on ice. Two themes under the floor, on the longest
 * text on the site. This test computes the ratios from the tokens themselves so
 * the next person who dims a reading surface finds out here.
 */

const css = readFileSync(join(process.cwd(), "app", "globals.css"), "utf8");

type RGB = [number, number, number];

function hex(value: string): RGB {
  const h = value.trim().replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/** WCAG relative luminance. */
function luminance([r, g, b]: RGB): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function ratio(fg: RGB, bg: RGB): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

/** Flattens a translucent foreground against an opaque background. */
function over(fg: RGB, bg: RGB, alpha: number): RGB {
  return fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha))) as RGB;
}

/** Pulls the custom properties out of one selector block. */
function tokens(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!block) throw new Error(`no block for ${selector}`);
  const out: Record<string, string> = {};
  for (const m of block[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const THEMES = [
  [":root", tokens(":root")],
  ['html[data-theme="amber"]', tokens('html[data-theme="amber"]')],
  ['html[data-theme="ice"]', tokens('html[data-theme="ice"]')],
] as const;

describe("phosphor themes define the tokens the guard needs", () => {
  it.each(THEMES.map((t) => [t[0], t[1]] as const))("%s has --bg and --green", (_name, vars) => {
    expect(vars["--bg"]).toMatch(/^#/);
    expect(vars["--green"]).toMatch(/^#/);
  });
});

describe("reading surfaces clear 4.5:1 on every theme", () => {
  it.each(THEMES.map((t) => [t[0], t[1]] as const))(
    "%s: body copy colour against the page",
    (_name, vars) => {
      expect(ratio(hex(vars["--green"]), hex(vars["--bg"]))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(THEMES.map((t) => [t[0], t[1]] as const))(
    "%s: --green-faint would NOT have cleared it",
    (_name, vars) => {
      // Documents why the surfaces use --green rather than --green-faint, so the
      // change reads as deliberate rather than as an inconsistency to tidy up.
      // The green theme passes on its own, which is precisely how this shipped.
      const faint = over(hex(vars["--green"]), hex(vars["--bg"]), 0.55);
      expect(ratio(faint, hex(vars["--bg"]))).toBeLessThan(5.0);
    },
  );
});

/**
 * Relief draws its contours in --green-dim and --green on --bg. Those are
 * graphical objects rather than text, so the applicable floor is WCAG 1.4.11's
 * 3:1 and not 4.5:1. Asserted here rather than in the tool, because this is
 * where the token blocks are parsed and where a theme is added.
 *
 * Guess before the first run, 2026-09-03: --green-dim on the green theme lands
 * near 4.7:1 by hand calculation. The run is what decides.
 */
describe("relief's contour colours are visible on every theme", () => {
  it.each(THEMES.map((t) => [t[0], t[1]] as const))("%s: an ordinary contour", (_name, vars) => {
    expect(ratio(hex(vars["--green-dim"]), hex(vars["--bg"]))).toBeGreaterThanOrEqual(3);
  });

  it.each(THEMES.map((t) => [t[0], t[1]] as const))("%s: an index contour", (_name, vars) => {
    expect(ratio(hex(vars["--green"]), hex(vars["--bg"]))).toBeGreaterThanOrEqual(3);
  });
});

describe("the prose rules use the token that passes", () => {
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    if (!m) throw new Error(`no rule for ${selector}`);
    return m[1];
  };

  it.each([
    ".prose",
    ".writing__desc",
    ".talk__line",
    ".page__lede",
    ".tools__blurb",
    ".tools__meta",
    ".tool__cantsee-item",
    ".tool__privacy",
  ])("%s does not use --green-faint for body text", (selector) => {
    expect(rule(selector)).not.toMatch(/color:\s*var\(--green-faint\)/);
  });

  it("records why --green-dim cannot be a label, theme by theme", () => {
    const dim = (name: string) => {
      const vars = THEMES.find((t) => t[0] === name)?.[1];
      if (!vars) throw new Error(`no theme ${name}`);
      return ratio(hex(vars["--green-dim"]), hex(vars["--bg"]));
    };

    // Passes here, which is how it would have shipped.
    expect(dim(":root")).toBeGreaterThanOrEqual(4.5);
    // And fails on both of the others, which is why it cannot be used.
    expect(dim('html[data-theme="amber"]')).toBeLessThan(4.5);
    expect(dim('html[data-theme="ice"]')).toBeLessThan(4.5);
  });

  /**
   * The privacy line is the first amber *sentence* on the site. Amber has
   * only ever been used for headings and single words, so nothing proved it
   * clears the floor as body text on every theme. Measured from the tokens.
   * If a theme fails here, the fix is `--green` on `.tool__privacy`, not a
   * looser number.
   */
  it("keeps the privacy line readable on every theme", () => {
    expect(rule(".tool__privacy")).toMatch(/color:\s*var\(--amber\)/);
    for (const [name, vars] of THEMES) {
      const amber = vars["--amber"] ?? tokens(":root")["--amber"];
      expect(ratio(hex(amber), hex(vars["--bg"])), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  /**
   * The Talk block's two small lines, the prompt above the title and the
   * address under the button, were `--green-dim` on `--bg-panel`. The panel is
   * lighter than the page, and the phone check's first real run read them at
   * 3.7 and 3.8:1 from the pixels on every profile. `--green` is the token the
   * block's own body line already uses on the same panel.
   */
  it("keeps the Talk block's small print on the token that passes on the panel", () => {
    for (const selector of [".talk__prompt", ".talk__alt"]) {
      expect(rule(selector), selector).toMatch(/color:\s*var\(--green\)/);
      expect(rule(selector), selector).not.toMatch(/color:\s*var\(--green-(dim|faint)\)/);
    }
  });

  it("keeps the glow off long-form prose", () => {
    // A text-shadow halo on every character is correct for a ten word terminal
    // readout and genuinely tiring across two thousand words.
    expect(rule(".prose")).toMatch(/text-shadow:\s*none/);
  });

  /**
   * HeroName renders the name as plain text on the server and swaps it for the
   * per-character magnetic layer on mount. Anything that differs between the two
   * shows up as a flash at hydration, on every load the boot sequence does not
   * happen to be covering.
   *
   * One thing did. `.heroname__plain` inherited the h1's own text-shadow
   * (0 0 4px / 0 0 16px) while `.heroname__ch` overrides it with `--glow`
   * (0 0 2px / 0 0 7px), so the name dimmed the moment React took over.
   */
  it("renders the hero name with the same glow before and after hydration", () => {
    const glow = /text-shadow:[^;]*var\(--glow\)/;
    expect(rule(".heroname__plain")).toMatch(glow);
    expect(rule(".heroname__ch")).toMatch(glow);
    // The h1 itself is what the plain copy used to inherit from, and it had the
    // green literal hardcoded, which is what made the flash a hue shift on amber
    // and ice rather than a change of radius. Nothing visible inherits it today,
    // so without this line the literal could come back and every test would stay
    // green on the one rule whose comment warns against exactly that.
    expect(rule(".hero__name")).toMatch(glow);
  });
});

/**
 * How hard the tube is allowed to flash.
 *
 * Three separate effects strobe the whole viewport, and on 2026-08-20 all three
 * were halved on Fergus's call: the periodic flicker, the channel-change burst
 * that fires on every route change, and the tap and degauss shockwaves. The
 * first two are here; the third lives in the shader and is guarded in
 * `components/system/PhosphorScreen.test.ts`.
 *
 * Each was individually defensible and collectively a strobe on a site people
 * read two-thousand-word articles on. The numbers are asserted rather than
 * eyeballed because "less aggressive" is exactly the kind of change that creeps
 * back up one commit at a time, with every commit looking reasonable.
 *
 * The power-on strike is deliberately NOT in scope. It happens once per session,
 * it is the shape of a tube coming to life, and dimming it would flatten the one
 * moment the whole conceit is built around.
 */
describe("the full-screen flashes are half what they were", () => {
  /** One @keyframes block, brace-matched: the rule contains nested blocks. */
  const keyframes = (name: string) => {
    const at = css.indexOf(`@keyframes ${name}`);
    if (at < 0) throw new Error(`no @keyframes ${name}`);
    const open = css.indexOf("{", at);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
    }
    throw new Error(`unterminated @keyframes ${name}`);
  };

  /** Every `opacity: n` in a block, in source order. */
  const opacities = (block: string) =>
    [...block.matchAll(/opacity:\s*([\d.]+)/g)].map((m) => Number(m[1]));

  it("peaks the periodic flicker at a quarter rather than a half", () => {
    // Was [0, 0.5, 0.15]: a green sheet over the entire viewport, every 3.2
    // seconds, on every page, forever. It is the one flash nobody opted into.
    expect(opacities(keyframes("flicker"))).toEqual([0, 0.25, 0.075]);
  });

  it("halves the channel-change static and the band that sweeps with it", () => {
    // Both are envelopes on top of fixed gradients, so halving the envelope is
    // exactly a halving of peak brightness and leaves the timing untouched.
    expect(opacities(keyframes("channel-static"))).toEqual([0.425, 0]);
    expect(opacities(keyframes("channel-band"))).toEqual([0.5, 0]);
  });

  it("opens the page from a line that is lit from its first frame (2026-09-27)", () => {
    // Out of scope for the halving above, and a different kind of guard: the
    // boot folds its mark into a bright line and the page's power-on takes over
    // from it. When the power-on faded in from nothing, the handoff showed about
    // a hundred milliseconds of black between the two lines.
    expect(opacities(keyframes("power-on"))).toEqual([1, 1, 1, 1]);
  });
});

/**
 * The table added on 2026-08-21 is a reading surface, and review was right that
 * the guard was not grown to cover it. A table is one of the few blocks a
 * retrieval step lifts whole, so it is also one of the few worth reading, which
 * makes borderline contrast in it a worse fault than in the chrome.
 *
 * `--bg-panel-2` rather than `--bg`, because `.prose__tablewrap` sets it.
 */
describe("prose tables clear 4.5:1 on every theme", () => {
  const panel = (vars: Record<string, string>) => hex(vars["--bg-panel-2"] ?? vars["--bg"]);

  it.each(THEMES.map((t) => [t[0], t[1]] as const))(
    "%s: header cells against the panel",
    (_name, vars) => {
      expect(ratio(hex(vars["--green-bright"]), panel(vars))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(THEMES.map((t) => [t[0], t[1]] as const))(
    "%s: body cells against the panel",
    (_name, vars) => {
      // `.prose__td` inherits `.prose`'s colour rather than setting one, so this
      // is the token that actually paints them.
      expect(ratio(hex(vars["--green"]), panel(vars))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("does not dim the table's own text with --green-faint or --green-dim", () => {
    // Anchored to the start of a declaration. Unanchored, this matched
    // `border-bottom-color: var(--green-dim)`, which is a rule about a line
    // rather than about text and is exactly what a border should be.
    const block = /\.prose__th\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(block).not.toMatch(/(?:^|[\s;])color:\s*var\(--green-(faint|dim)\)/);
  });
});

/** Every block with exactly this prelude, matched by counting braces. */
function mediaBlocks(prelude: string): string {
  const needle = `@media ${prelude} {`;
  const found: string[] = [];
  for (let from = 0; ; ) {
    const at = css.indexOf(needle, from);
    if (at < 0) break;
    const open = at + needle.length - 1;
    let depth = 0;
    let i = open;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) break;
    }
    found.push(css.slice(open + 1, i));
    from = i + 1;
  }
  if (found.length === 0) throw new Error(`no @media ${prelude} block`);
  return found.join("\n");
}

/**
 * The boot typed a BIOS until 2026-11-29, and its narrow-screen type size had
 * to hold the longest leader line. It draws one line now and types nothing, so
 * the rule is that none of that text styling is left behind to rot.
 */
describe("the boot overlay carries no text rules", () => {
  it("has no BIOS, memory, mark or skip styling anywhere", () => {
    const boot = readFileSync(join(process.cwd(), "components", "boot.css"), "utf8");
    for (const sheet of [css, boot]) {
      expect(sheet).not.toMatch(/\.boot__(inner|lines|mem|mark|stroke|spot|fold|skip)\b/);
    }
    expect(boot).toMatch(/\.boot__line\s*\{/);
    expect(boot).toMatch(/\.boot__cover\s*\{/);
  });
});

/**
 * The status bar went on 2026-11-25. Its job is one handle in the bottom right
 * that grows the terminal out of itself like a Mac window (components/TermDock.tsx),
 * plus a way back from gravity and eject while either is on. These hold the
 * parts a screenshot would not show coming back wrong.
 */
describe("the terminal's dock", () => {
  const ruleBody = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    if (at < 0) return "";
    return css.slice(at, css.indexOf("}", at));
  };

  it("leaves nothing of the status bar behind", () => {
    expect(css).not.toMatch(/\.statusbar|\.machine__|--status-h/);
  });

  it("gives the handle and the ways back a thumb-sized target on every screen", () => {
    expect(ruleBody(".term-handle,\n.dock-pill")).toContain("height: 48px");
    expect(ruleBody(".term-handle")).toContain("min-width: 48px");
  });

  it("keeps the last thing on every page clear of the handle", () => {
    expect(ruleBody(".screen")).toContain("var(--dock-clear)");
  });

  it("animates the genie only for people who have not asked for stillness", () => {
    const motion = mediaBlocks("(prefers-reduced-motion: no-preference)");
    expect(motion).toMatch(/\.shell\.is-opening\s*\{[^}]*genie-in/);
    expect(motion).toMatch(/\.shell\.is-closing\s*\{[^}]*genie-out/);
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "");
    expect(outside).not.toMatch(/animation:\s*genie/);
  });

  it("grows the window out of the middle of the handle", () => {
    expect(ruleBody(".shell")).toContain("transform-origin: calc(100% - 24px) calc(100% + 38px)");
  });

  it("hides the dock under the boot and inside the arcade", () => {
    expect(css).toMatch(/\.booting \.term-dock,\s*\.booting \.shell\s*\{\s*visibility: hidden;/);
  });
});

describe("a hard load is never re-hidden (Fergus, 2026-09-06)", () => {
  // Measured with a real GPU on 2026-09-06: the page painted, then at
  // hydration 2.5s later (4s on a throttled Pixel) every raster block was
  // still opacity 0 and the title flipped to scrambled glyphs. The pre-hide
  // used to key on `html.js`, which is set before first paint, so the server
  // HTML was hidden for as long as hydration took. It now keys on
  // `html.navigated`, which only exists once the visitor has moved inside the
  // site, and on `.is-unseen`, which RasterReveal adds at hydration to blocks
  // that are below the fold.
  const motion = mediaBlocks("(prefers-reduced-motion: no-preference)");

  it("no longer hides every reveal block behind the js flag", () => {
    expect(motion).not.toMatch(/html\.js \.raster:not\(\.is-revealed\)\s*\{/);
  });

  it("hides blocks only after an in-site navigation, or when marked unseen", () => {
    expect(motion).toMatch(/html\.navigated \.raster:not\(\.is-revealed\)/);
    expect(motion).toMatch(/\.raster\.is-unseen/);
  });

  it("can reveal without the animation, for a block the visitor is already looking at", () => {
    expect(motion).toMatch(/\.raster\.is-instant[^{]*\{[^}]*animation: none/);
  });
});

describe("the arcade measures the same cell it draws", () => {
  it("owns the font token above the probe and grid, never on either sibling", () => {
    expect(tokens(".arcade")["--arcade-font"]).toBe("15px");
    expect(tokens(".arcade__grid")["--arcade-font"]).toBeUndefined();
    expect(tokens(".arcade__probe")["--arcade-font"]).toBeUndefined();
    expect(css).toMatch(/@media \(min-width: 601px\) \{\s*\.arcade \{\s*--arcade-font: 16px;/);
  });

  it("makes the entire input surface non-scrolling, not only the grid", () => {
    const arcade = /\.arcade\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(arcade).toContain("touch-action: none");
    expect(arcade).toContain("overscroll-behavior: contain");
  });
});

describe("a phone shows the whole nav row (Fergus, 2026-11-29)", () => {
  // The scrolling list cut the third link at "cd proje" on a 390px phone. On a
  // narrow screen the prompt now says "$ cd" once and the links are its
  // arguments, which fits from 360px up.
  const phone = mediaBlocks("(max-width: 680px)");
  const rule = (selector: string) =>
    new RegExp(`${selector.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}\\s*\\{([^}]*)\\}`).exec(phone)?.[1] ?? "";

  it("says cd once, in the prompt, and drops it from each link", () => {
    expect(phone).toMatch(/\.nav__user,\s*\.nav__cd\s*\{\s*display: none;/);
    expect(rule(".nav__prompt::after")).toContain('content: "$ cd"');
    const nav = readFileSync(join(process.cwd(), "components", "Nav.tsx"), "utf8");
    expect(nav).toMatch(/<span className="nav__cd">cd <\/span>\s*\{it\.label\}/);
  });

  it("keeps the prompt a 44px target: it is still the arcade's hold door", () => {
    expect(rule(".nav__prompt")).toContain("min-width: 44px");
  });

  it("fits a 360px phone, counted from the real labels", async () => {
    const { navShown } = await import("@/content/nav");
    const px = 0.8 * 16; // the phone nav's font size
    const advance = 0.6; // characters per em for the monospace stack
    const pad = Number(/padding: 0 (\d+)px/.exec(rule(".nav__link"))?.[1]);
    const home = Number(/min-width: (\d+)px/.exec(rule(".nav__list li:first-child .nav__link"))?.[1]);
    const prompt = Number(/min-width: (\d+)px/.exec(rule(".nav__prompt"))?.[1]);
    expect(pad).toBeGreaterThan(0);
    const links = navShown.reduce(
      (sum, item) => sum + Math.max(item.href === "/" ? home : 0, item.label.length * px * advance + 2 * pad),
      0,
    );
    // 4px of list padding on the right, and nothing between the links.
    expect(prompt + links + 4).toBeLessThanOrEqual(360);
    // Every link is a thumb wide, the one-character home link included.
    expect(home).toBeGreaterThanOrEqual(44);
    expect(rule(".nav__list")).toContain("gap: 0");
  });

  it("comes after the 768px block, so it wins where both apply", () => {
    expect(css.indexOf("@media (max-width: 680px)")).toBeGreaterThan(css.indexOf(".nav__list li {"));
  });
});

describe("the phone nav scrolls rather than clips", () => {
  // Six links (seven with the arcade) do not fit a 390px bar. Measured live on
  // 2026-09-06: the list ended at 551px in a 390px viewport, "cd tools" and
  // "cd mcp" were off the edge with nothing to scroll, and the phone check
  // called the route ok. Fergus chose a sideways-scrolling list with an edge
  // fade over shorter labels or a menu.
  const narrow = mediaBlocks("(max-width: 768px)");
  const list = /\.nav__list\s*\{([^}]*)\}/.exec(narrow)?.[1] ?? "";

  it("lets the list scroll sideways and hides the scrollbar", () => {
    expect(list).toContain("overflow-x: auto");
    expect(list).toContain("scrollbar-width: none");
  });

  it("does not fade the trailing edge: the clipped link is the affordance", () => {
    // A mask fade was the first version. The phone check read the clipped
    // link under it at 1.23:1, and it was right: a faded sliver of "cd tools"
    // is text nobody can read. The cut itself says "more this way", which is
    // how every tab strip on a phone says it, and the list snaps to a link.
    expect(list).not.toMatch(/mask-image/);
    expect(list).toContain("scroll-snap-type: x proximity");
    expect(narrow).toMatch(/\.nav__list li\s*\{[^}]*scroll-snap-align: start/);
  });

  it("no longer spreads the links to fill a bar they cannot fit", () => {
    expect(list).not.toContain("justify-content: space-between");
  });

  it("keeps the bar itself from scrolling, so the progress line stays put", () => {
    const nav = /\.nav\s*\{([^}]*)\}/.exec(narrow)?.[1] ?? "";
    expect(nav).toContain("overflow: hidden");
  });
});

describe("small phone fixes (2026-09-06)", () => {
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  };

  it("keeps the terminal's prompt out from under the fixed nav", () => {
    // Native validation scrolls the first invalid field to the top of the
    // viewport, which on this site is under a 44px fixed bar: seen live, the
    // "fill out this field" bubble pointed at a field the nav was covering.
    expect(rule(".term__input")).toMatch(/scroll-margin-top:\s*calc\(var\(--nav-h\)/);
  });

  it("lets a one-line code box wrap when asked, so the MCP endpoint is whole on a phone", () => {
    expect(css).toMatch(/\.prose__pre--wrap code\s*\{[^}]*white-space: pre-wrap/);
  });
});

describe("the article template under the phone instrument (2026-09-06)", () => {
  // The instrument drove only /tools* until today. The first run over the
  // articles found the meta line, the contents title and the chart captions
  // on --green-dim, which is 4.4 to 4.5:1 on a panel and under the floor, and
  // the contents links and the back link at 20px tall.
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  };

  it.each([".post__meta", ".post__toc-title", ".chart__caption", ".chart__data summary"])(
    "%s uses the token that clears 4.5:1 on a panel",
    (selector) => {
      expect(rule(selector)).toMatch(/color:\s*var\(--green\)/);
      expect(rule(selector)).not.toMatch(/--green-dim/);
    },
  );

  it("gives the contents links and the footer links a thumb's height on touch", () => {
    const touch = mediaBlocks("(hover: none)");
    expect(touch).toMatch(/\.post__toc a[^{]*\{[^}]*min-height: 44px/);
    expect(touch).toMatch(/\.post__foot a[^{]*\{[^}]*min-height: 44px/);
  });

  it("draws the meta line's separators rather than writing them", () => {
    expect(css).toMatch(/\.post__dot::before\s*\{[^}]*content:\s*" · "/);
  });
});

describe("secondary text and small controls on the phone composite (2026-09-06)", () => {
  // The first every-route run of the phone instrument read every --green-dim
  // line on the home page at 3.5 to 3.9:1: the 7px glow fills the rect of a
  // 13px word and reads as green ground, which is what a person sees too.
  // On touch the dim token is lifted and the glow comes off small secondary
  // text. The terminal's chips, label and input, and the contact list's links,
  // were 24 to 32px tall.
  const touch = mediaBlocks("(hover: none)");

  it("lifts --green-dim on touch, for every phosphor", () => {
    expect(touch).toMatch(/:root\s*\{[^}]*--green-dim:\s*#[0-9a-f]{6}/);
    expect(touch).toMatch(/html\[data-theme="amber"\]\s*\{[^}]*--green-dim:/);
    expect(touch).toMatch(/html\[data-theme="ice"\]\s*\{[^}]*--green-dim:/);
  });

  it.each(THEMES)("%s: touch secondary text has contrast headroom on the page and panels", (selector, vars) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const lifted = new RegExp(`${escaped}\\s*\\{[^}]*--green-dim:\\s*(#[0-9a-f]{6})`).exec(touch)?.[1];
    expect(lifted).toBeDefined();
    for (const ground of [vars["--bg"], vars["--bg-panel"]]) {
      expect(ratio(hex(lifted!), hex(ground))).toBeGreaterThanOrEqual(6);
    }
  });

  it("takes the glow off small secondary text on touch", () => {
    expect(touch).toMatch(/\.hero__loc,[^{]*\.hl__k[^{]*\{[^}]*text-shadow: none/);
  });

  it("gives the terminal chips, its prompt and the contact links a thumb's height", () => {
    expect(touch).toMatch(/\.term__hint[^{]*\{[^}]*min-height: 44px/);
    expect(touch).toMatch(/\.term__input[^{]*\{[^}]*min-height: 44px/);
    expect(touch).toMatch(/\.contact__row a[^{]*\{[^}]*min-height: 44px/);
  });
});

it("reserves the fixed nav in the document's native validation scrollport", () => {
  // WebKit's validation scrolling ignores the field's scroll-margin-top.
  // The document padding keeps the focused field below the fixed bar.
  expect(css).toMatch(/html\s*\{[^}]*scroll-padding-top:\s*calc\(var\(--nav-h\) \+ var\(--sp-3\)\)/);
});

describe("the feed link on touch", () => {
  it("gives the standalone RSS link a thumb's height", () => {
    expect(mediaBlocks("(hover: none)")).toMatch(/\.writing__feed a[^{]*\{[^}]*min-height: 44px/);
  });
});
