/**
 * Finds controls left in the browser's own font. Browsers don't let a button or field inherit the
 * page's font, so one that no rule covers ignores the theme.
 */

// Runs in the page, so it must not close over anything.
function controlFontInPage() {
  const CONTROLS = 'button, input, select, textarea';
  // Third-party DOM that styles its own controls.
  const FOREIGN = '.monaco-editor, .monaco-diff-editor, .xterm';

  // A frame has none of the page's CSS, so its controls show the browser's defaults.
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const defaults = new Map();
  for (const tag of CONTROLS.split(', ')) {
    const control = frame.contentDocument.createElement(tag);
    frame.contentDocument.body.append(control);
    defaults.set(tag, frame.contentWindow.getComputedStyle(control).fontFamily);
  }
  frame.remove();

  const findings = new Map();
  for (const control of document.querySelectorAll(CONTROLS)) {
    if (!control.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    // Conduit's own panel inside an editor answers to the theme again.
    if (control.closest(`.peekzone, ${FOREIGN}`)?.matches(`:not(.peekzone)`)) continue;
    const tag = control.tagName.toLowerCase();
    const { fontFamily } = getComputedStyle(control);
    if (fontFamily !== defaults.get(tag)) continue;
    const path = `${tag}${[...control.classList].map((name) => `.${name}`).join('')}`;
    findings.set(path, { path, font: fontFamily });
  }
  return [...findings.values()];
}

export function auditControlFont(page) {
  return page.evaluate(controlFontInPage);
}
