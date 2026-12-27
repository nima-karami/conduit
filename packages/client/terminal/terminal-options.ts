// The xterm setup every Conduit terminal shares, so a remote pane and a local pane cannot drift
// apart on font, theme, ConPTY or WebGL handling. A caller adds only what is its own.

import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import type { ITerminalOptions, Terminal } from '@xterm/xterm';
import { motionLevel, onMotionLevelChange } from '../motion/allowed';
import { windowsPtyOptions } from './terminal-conpty';
import { terminalFontFamily } from './terminal-fonts';
import { terminalGpu } from './terminal-gpu';
import { buildXtermTheme, monoStack } from './xterm-theme';

export function baseTerminalOptions(o: {
  fontMono: string;
  fontSize: number;
  windowsPty: WindowsPtyInfo | undefined;
}): ITerminalOptions {
  return {
    fontFamily: terminalFontFamily() ?? monoStack(o.fontMono),
    fontSize: o.fontSize,
    // Must be 1.0 so box-drawing characters (│ ┌ └) connect vertically; extra
    // leading breaks them into dashes.
    lineHeight: 1.0,
    // A fallback-face glyph wider than the cell (✔ ⏺ from the symbol font) is scaled into it
    // instead of overlapping its neighbour.
    rescaleOverlappingGlyphs: true,
    cursorBlink: motionLevel() !== 'off',
    // xterm's default ring is 1000 lines — roughly eight seconds of a working agent.
    // Once the ring is full, a scrolled-up reader is pushed AWAY from the bottom on
    // every trimmed line (see TerminalPane's follow-state listener), so a small ring turns
    // ordinary reading into the runaway-scroll bug. Bigger ring, rarer trimming.
    scrollback: 10000,
    // Canvas stays transparent (R4.3b); the configurable surface (colour × opacity) lives on the
    // `.termwrap` container via `--term-surface`, so opacity changes cascade through CSS without
    // re-theming. Each pane's re-theme effect re-applies foreground/ANSI colours.
    theme: buildXtermTheme(),
    allowProposedApi: true,
    ...windowsPtyOptions(o.windowsPty),
    // Transparent so the container surface and animated app backdrop show through.
    allowTransparency: true,
  };
}

/**
 * Gives an opened terminal its WebGL slot, reports its context loss and keeps its cursor still
 * while animations are off. Returns the release, which drops the listeners and frees the slot. Call after `term.open`: the listener needs the canvas.
 */
export function attachTerminalGpu(
  term: Terminal,
  opts: { visible: boolean; onFontRefresh?: () => void },
): () => void {
  const reportLoss = () => terminalGpu.reportLoss(term);
  // `webglcontextlost` doesn't bubble out of xterm's canvas; capture still sees it.
  term.element?.addEventListener('webglcontextlost', reportLoss, true);
  const unfollow = onMotionLevelChange(() => {
    term.options.cursorBlink = motionLevel() !== 'off';
  });
  const release = terminalGpu.register(term, opts.onFontRefresh, { visible: opts.visible });
  return () => {
    term.element?.removeEventListener('webglcontextlost', reportLoss, true);
    unfollow();
    release();
  };
}
