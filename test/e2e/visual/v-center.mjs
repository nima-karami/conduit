/**
 * Vertical-centering detector: finds one-line rows whose content does not sit on the row's
 * middle. Text is placed by its glyphs, not its box: the centre of a run of text is half its
 * cap height above its baseline (canvas `measureText` with the run's own font), so a label
 * whose box is centred but whose font carries an uneven ascent and descent is still caught.
 *
 *   const findings = await auditVCenter(page);
 *
 * Two references, depending on what the eye can see:
 *  - a container with a visible surface (fill, top or bottom border, shadow) — a toast, a
 *    button, a chip: each child against the middle of that surface;
 *  - a bare flex or grid row: its children against each other (the spread of their centres).
 * Rows that wrap, multi-line text, and anything taller than `maxRowPx` are not rows; skipped.
 *
 * A finding has text-fit.mjs's shape (`kind: 'off-center'`), so the sweep crops and re-crops it
 * the same way. Heuristic by nature — every finding is a lead to confirm by eye, not a verdict.
 */

const DEFAULT_IGNORE = [
  '.monaco-editor',
  '.xterm',
  'canvas',
  'script',
  'style',
  'noscript',
  'template',
  '.sr-only',
  '.react-flow__edge-textwrapper',
];

/**
 * In-page body. Serialised into `page.evaluate`, so it must not close over anything.
 * @param {{ root?: string, defaults: string[], tol: number, maxRowPx: number }} opts
 */
function vcenterInPage(opts) {
  const root = (opts.root && document.querySelector(opts.root)) || document.body;
  const ignoreSel = opts.defaults.join(',');
  const { tol, maxRowPx } = opts;
  const VW = window.innerWidth;
  const VH = window.innerHeight;
  const cs = (el) => getComputedStyle(el);
  const ctx = document.createElement('canvas').getContext('2d');
  const metrics = new Map();

  const fontMetrics = (s) => {
    const font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    let m = metrics.get(font);
    if (!m) {
      ctx.font = font;
      const h = ctx.measureText('H');
      m = {
        ascent: h.fontBoundingBoxAscent,
        descent: h.fontBoundingBoxDescent,
        cap: h.actualBoundingBoxAscent,
      };
      metrics.set(font, m);
    }
    return m;
  };

  const alpha = (color) => {
    if (!color || color === 'transparent') return 0;
    const slash = color.match(/\/\s*([\d.]+)(%?)\s*\)$/);
    if (slash) return Number.parseFloat(slash[1]) / (slash[2] ? 100 : 1);
    const m = color.match(/rgba\(([^)]+)\)/);
    if (!m) return 1;
    const parts = m[1].split(/[,\s]+/).filter(Boolean);
    return parts.length >= 4 ? Number.parseFloat(parts[3]) : 1;
  };

  /** A surface the eye reads as the box the content sits in. */
  const decorated = (s) =>
    alpha(s.backgroundColor) > 0.04 ||
    (Number.parseFloat(s.borderTopWidth) > 0 &&
      alpha(s.borderTopColor) > 0.04 &&
      Number.parseFloat(s.borderBottomWidth) > 0 &&
      alpha(s.borderBottomColor) > 0.04) ||
    s.backgroundImage !== 'none';

  const shortPath = (el) => {
    const bits = [];
    let n = el;
    while (n && n !== document.body && bits.length < 4) {
      let s = n.tagName.toLowerCase();
      const cls = [...n.classList].filter((c) => !/^(chamfer|inkbox)/.test(c)).slice(0, 2);
      if (cls.length) s += `.${cls.join('.')}`;
      bits.unshift(s);
      n = n.parentElement;
    }
    return bits.join(' > ');
  };
  const plain = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const onScreen = (r) =>
    r.width > 0 && r.height > 0 && r.right > 0 && r.left < VW && r.bottom > 0 && r.top < VH;
  const inFlow = (s) => s.position !== 'absolute' && s.position !== 'fixed' && s.display !== 'none';
  const REPLACED = new Set([
    'svg',
    'img',
    'video',
    'input',
    'select',
    'textarea',
    'progress',
    'meter',
  ]);
  const isRow = (s) =>
    /flex|grid/.test(s.display) &&
    !(s.display.includes('flex') && s.flexDirection.startsWith('column'));

  /** One-line text's cap middle, or null for empty or wrapped text. */
  const textCenter = (node) => {
    if (!node.textContent.trim()) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    if (!rects.length) return null;
    const top = Math.min(...rects.map((r) => r.top));
    if (rects.some((r) => Math.abs(r.top - top) > 1)) return { wrapped: true };
    const m = fontMetrics(cs(node.parentElement));
    const r = rects[0];
    // The inline box's content area is ascent + descent tall; the baseline sits ascent below its top.
    const baseline = r.top + (r.height - (m.ascent + m.descent)) / 2 + m.ascent;
    return { center: baseline - m.cap / 2, top: r.top, bottom: r.bottom };
  };

  const findings = [];
  const seen = new Set();
  const push = (container, child, delta, ref, childRect) => {
    const r = container.getBoundingClientRect();
    if (!onScreen(r)) return;
    const path = shortPath(container);
    const childPath =
      child.nodeType === 3 ? `${shortPath(child.parentElement)}::text` : shortPath(child);
    const key = `${path}|${childPath}|${Math.round(delta * 2) / 2}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      kind: 'off-center',
      path,
      text: (container.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120),
      rects: [plain(r), childRect],
      union: plain(r),
      detail: { deltaPx: Math.round(delta * 10) / 10, ref, child: childPath, other: childPath },
    });
  };

  /**
   * The visual middle of a node, or null when it shows nothing. Checks every row it passes, so
   * one walk from the root covers the whole tree.
   */
  const memo = new Map();
  function vis(node) {
    if (node.nodeType === 3) {
      const t = textCenter(node);
      return t?.wrapped ? null : t;
    }
    if (node.nodeType !== 1) return null;
    if (memo.has(node)) return memo.get(node);
    let out = null;
    const el = node;
    if (el.matches(ignoreSel) || !visible(el)) {
      memo.set(el, null);
      return null;
    }
    const s = cs(el);
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    if (REPLACED.has(tag)) {
      out =
        r.width && r.height ? { center: r.top + r.height / 2, top: r.top, bottom: r.bottom } : null;
      memo.set(el, out);
      return out;
    }
    const kids = [];
    for (const k of el.childNodes) {
      if (k.nodeType === 1 && !inFlow(cs(k))) {
        vis(k); // still walk positioned subtrees for their own rows
        continue;
      }
      const v = vis(k);
      if (v) kids.push({ node: k, ...v });
    }
    const box = { center: r.top + r.height / 2, top: r.top, bottom: r.bottom };
    if (decorated(s) && r.height > 0) out = box;
    else if (kids.length) {
      const top = Math.min(...kids.map((k) => k.top));
      const bottom = Math.max(...kids.map((k) => k.bottom));
      out = { center: kids.reduce((a, k) => a + k.center, 0) / kids.length, top, bottom };
    }
    check(el, s, r, kids);
    memo.set(el, out);
    return out;
  }

  function check(el, s, r, kids) {
    if (!kids.length || r.height > maxRowPx || !onScreen(r)) return;
    const row = isRow(s) || el.tagName === 'BUTTON';
    const surface = decorated(s);
    if (!row && !surface) return;
    // One line: every child overlaps every other vertically.
    const lo = Math.max(...kids.map((k) => k.top));
    const hi = Math.min(...kids.map((k) => k.bottom));
    if (kids.length > 1 && hi - lo < 2) return;
    if (surface) {
      const mid = r.top + r.height / 2;
      for (const k of kids) {
        const d = k.center - mid;
        if (Math.abs(d) >= tol)
          push(el, k.node, d, 'surface', {
            left: r.left,
            top: k.top,
            right: r.right,
            bottom: k.bottom,
          });
      }
    } else if (row && kids.length > 1) {
      const centers = kids.map((k) => k.center);
      const spread = Math.max(...centers) - Math.min(...centers);
      if (spread >= tol) {
        const mean = centers.reduce((x, y) => x + y, 0) / centers.length;
        const off = (k) => Math.abs(k.center - mean);
        const odd = kids.reduce((a, k) => (off(k) > off(a) ? k : a));
        push(el, odd.node, spread, 'siblings', {
          left: r.left,
          top: odd.top,
          right: r.right,
          bottom: odd.bottom,
        });
      }
    }
  }

  vis(root);
  return findings;
}

/**
 * Audit the page (or a subtree) for one-line rows whose content is off their middle.
 * @param {object} page A Playwright page.
 * @param {{ root?: string, tol?: number, maxRowPx?: number }} [opts]
 */
// 1.5px: Chromium rounds a small font's ascent, descent and hinted cap height to whole pixels,
// which leaves most 12–13px text up to ~1px above its box's middle everywhere; that is the
// renderer, not a layout. Offsets past it are.
export async function auditVCenter(page, { root, tol = 1.5, maxRowPx = 48 } = {}) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(vcenterInPage, { root, defaults: DEFAULT_IGNORE, tol, maxRowPx });
}
