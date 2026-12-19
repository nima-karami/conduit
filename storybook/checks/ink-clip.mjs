/**
 * Finds one-line labels whose own box slices their letters, such as the tail of a "g".
 * auditTextFit can't: it compares line boxes and tolerates 2 px, more than a whole descender.
 */

const SURFACES = '.sidebar, .links-list, .topbar, .tabbar-wrap, .statusbar, .update-card';

// Runs in the page, so it must not close over anything.
function inkClipInPage(surfaces) {
  const TOLERANCE = 0.5;
  // Glyph bounds at label size come back rounded to whole pixels, so they are read large and scaled.
  const MEASURE_PX = 1000;
  const context = document.createElement('canvas').getContext('2d');
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const findings = [];
  const ignored = 'script, style, svg, .monaco-editor, .xterm, .katex, .sr-only';

  const clipperOf = (element) => {
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const { display, overflowY } = getComputedStyle(node);
      if (display === 'inline' || display === 'contents' || overflowY === 'visible') continue;
      return overflowY === 'hidden' || overflowY === 'clip' ? node : null;
    }
    return null;
  };

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    const raw = node.nodeValue.trim();
    if (!raw || !element?.closest(surfaces) || element.closest(ignored)) continue;
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const clipper = clipperOf(element);
    if (!clipper) continue;
    range.selectNodeContents(node);
    const lines = [...range.getClientRects()].filter((rect) => rect.width > 0.5);
    if (lines.length !== 1) continue;

    const style = getComputedStyle(element);
    const text = style.textTransform === 'uppercase' ? raw.toUpperCase() : raw;
    const face = (px) => `${style.fontStyle} ${style.fontWeight} ${px}px ${style.fontFamily}`;
    const size = Number.parseFloat(style.fontSize);
    context.font = face(size);
    const font = context.measureText(text);
    const ascent = Math.round(font.fontBoundingBoxAscent);
    const fontLine = ascent + Math.round(font.fontBoundingBoxDescent);
    const baseline = lines[0].top + ascent;
    context.font = face(MEASURE_PX);
    const ink = context.measureText(text);
    const top = baseline - (ink.actualBoundingBoxAscent * size) / MEASURE_PX;
    const bottom = baseline + (ink.actualBoundingBoxDescent * size) / MEASURE_PX;

    const box = clipper.getBoundingClientRect();
    // A zoomed canvas scales the box but not the font size read above.
    if (Math.abs(box.height - clipper.offsetHeight) > 1) continue;
    const border = getComputedStyle(clipper);
    const clipTop = box.top + Number.parseFloat(border.borderTopWidth);
    const clipBottom = box.bottom - Number.parseFloat(border.borderBottomWidth);
    // Wholly outside is text scrolled or collapsed away, not a sliced letter.
    if (bottom <= clipTop || top >= clipBottom) continue;
    // macOS can set the baseline 1 px lower than Linux, which shows once the box is under a line tall.
    const shift = clipBottom - clipTop < fontLine - TOLERANCE ? 1 : 0;
    const cut = Math.max(bottom + shift - clipBottom, clipTop - top);
    if (cut <= TOLERANCE) continue;
    findings.push({
      path: `${clipper.tagName.toLowerCase()}${[...clipper.classList].map((name) => `.${name}`).join('')}`,
      text: raw,
      cut: Math.round(cut * 10) / 10,
    });
  }
  return findings;
}

export async function auditInkClip(page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page.evaluate(inkClipInPage, SURFACES);
}
