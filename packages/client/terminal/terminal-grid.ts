import { isCountedInput } from '@conduit/workspace/conduit-mcp/draft-input';
import type { SizeOwnerState } from '@conduit/workspace/contracts/terminal-size';
import type { TermGeometry } from '@conduit/workspace/protocol';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import { isViewportAtBottom, wheelScrollLines } from './terminal-scroll';
import { sizeDiffers } from './terminal-size';

const CLAIM_TIMEOUT_MS = 1_500;
const MIN_MIRROR_SCALE = 0.7;

export function mirrorLayout({
  grid,
  own,
  fontSize,
}: {
  grid: TermGeometry;
  own: TermGeometry;
  fontSize: number;
}): { fontSize: number; scrollX: boolean } {
  const horizontalScale = own.cols / grid.cols;
  const scale = Math.min(1, horizontalScale, own.rows / grid.rows);
  return {
    fontSize: Math.max(
      (fontSize * (MIN_MIRROR_SCALE * 100)) / 100,
      Math.floor(fontSize * scale * 2) / 2,
    ),
    scrollX: horizontalScale < MIN_MIRROR_SCALE,
  };
}

export interface GridView {
  readonly owner: SizeOwnerState;
  apply(size: TermGeometry, owner: SizeOwnerState): boolean;
  noteReport(size: TermGeometry): void;
  setConnected(connected: boolean): void;
  refit(starting?: boolean): boolean;
  input(data: string, source?: 'pointer'): void;
  claim(): void;
  dispose(): void;
}

export function createGridView(o: {
  term: Pick<Terminal, 'cols' | 'rows' | 'resize' | 'options'>;
  fit: Pick<FitAddon, 'fit' | 'proposeDimensions'>;
  proposeAsOwner?(): TermGeometry | undefined;
  visible(): boolean;
  chosenFontSize(): number;
  initialOwner: SizeOwnerState;
  report(size: TermGeometry, claim: boolean): void;
  send(data: string): void;
  onChange(state: { owner: SizeOwnerState; scrollX: boolean }): void;
}): GridView {
  const { term, fit } = o;
  let owner = o.initialOwner;
  let grid: TermGeometry | null = null;
  let claimUntil = 0;
  let alive = true;
  let connected = true;
  let lastReport: TermGeometry | null = null;
  let lastState = { owner, scrollX: false };
  const notify = (scrollX: boolean) => {
    if (
      lastState.owner.owner === owner.owner &&
      lastState.owner.name === owner.name &&
      lastState.scrollX === scrollX
    )
      return;
    lastState = { owner, scrollX };
    o.onChange(lastState);
  };

  const mirror = () => {
    if (!grid || !o.visible()) {
      if (grid && sizeDiffers(term, grid)) term.resize(grid.cols, grid.rows);
      notify(lastState.scrollX);
      return;
    }
    const fontSize = o.chosenFontSize();
    term.options.fontSize = fontSize;
    const own = fit.proposeDimensions();
    const layout = own ? mirrorLayout({ grid, own, fontSize }) : { fontSize, scrollX: false };
    term.options.fontSize = layout.fontSize;
    if (sizeDiffers(term, grid)) term.resize(grid.cols, grid.rows);
    notify(layout.scrollX);
  };

  const fitAndReport = () => {
    term.options.fontSize = o.chosenFontSize();
    if (!fit.proposeDimensions()) return false;
    fit.fit();
    o.report({ cols: term.cols, rows: term.rows }, false);
    return true;
  };

  const claim = () => {
    if (!alive || !connected || !o.visible()) return;
    const previousFont = term.options.fontSize;
    let size: TermGeometry | undefined;
    term.options.fontSize = o.chosenFontSize();
    try {
      size = o.proposeAsOwner ? o.proposeAsOwner() : fit.proposeDimensions();
    } finally {
      term.options.fontSize = previousFont;
    }
    if (!size) return;
    claimUntil = performance.now() + CLAIM_TIMEOUT_MS;
    o.report(size, true);
  };

  return {
    get owner() {
      return owner;
    },
    apply(size, nextOwner) {
      if (!alive) return false;
      if (
        owner.owner === 'you' &&
        nextOwner.owner === 'you' &&
        lastReport &&
        sizeDiffers(lastReport, size)
      )
        return false;
      if (nextOwner.owner !== 'you') lastReport = null;
      grid = size;
      owner = nextOwner;
      claimUntil = 0;
      if (owner.owner !== 'you') {
        mirror();
        return true;
      }
      term.options.fontSize = o.chosenFontSize();
      if (sizeDiffers(term, size)) term.resize(size.cols, size.rows);
      notify(false);
      return true;
    },
    noteReport(size) {
      lastReport = size;
    },
    setConnected(value) {
      connected = value;
      if (value) return;
      claimUntil = 0;
      lastReport = null;
      if (owner.owner !== 'you') mirror();
    },
    refit(starting = false) {
      if (!alive || !connected || !o.visible()) return false;
      if (owner.owner === 'you' || (starting && owner.owner === 'none')) return fitAndReport();
      if (performance.now() >= claimUntil) mirror();
      // A known owner controls the dimensions, but the first local attach still needs its grid.
      if (starting && grid) {
        o.report(grid, false);
        return true;
      }
      return false;
    },
    input(data, source) {
      if (!alive) return;
      if (
        owner.owner !== 'you' &&
        performance.now() >= claimUntil &&
        source !== 'pointer' &&
        isCountedInput(data)
      )
        claim();
      o.send(data);
    },
    claim,
    dispose() {
      alive = false;
    },
  };
}

export function followGridBottom(
  viewport: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'> & {
    classList: Pick<DOMTokenList, 'contains'>;
  },
  outputHeight: () => number = () => viewport.scrollHeight,
): () => void {
  let previousBottom = 0;
  return () => {
    if (!viewport.classList.contains('terminal-grid-scroll--mirror')) {
      previousBottom = 0;
      return;
    }
    const bottom = Math.max(
      0,
      Math.min(viewport.scrollHeight, outputHeight()) - viewport.clientHeight,
    );
    // The previous extent distinguishes following output from reading an older row.
    if (isViewportAtBottom(Math.ceil(viewport.scrollTop), previousBottom))
      viewport.scrollTop = bottom;
    previousBottom = bottom;
  };
}

function bindGridScroll(
  host: HTMLElement,
  term: Pick<Terminal, 'element' | 'modes' | 'rows' | 'buffer' | 'onWriteParsed'>,
) {
  const viewport = host.closest<HTMLElement>('.terminal-grid-scroll');
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!viewport || !screen) return;
  // The owner may have hundreds of empty rows below the prompt.
  const follow = followGridBottom(viewport, () => {
    const buffer = term.buffer.active;
    const rows = buffer.baseY - buffer.viewportY + buffer.cursorY + 1;
    return Math.ceil((screen.clientHeight * rows) / term.rows);
  });
  const writes = term.onWriteParsed(follow);
  const observer = new ResizeObserver(follow);
  observer.observe(viewport);
  observer.observe(screen);
  follow();
  const wheel = (event: WheelEvent) => {
    if (
      !viewport.classList.contains('terminal-grid-scroll--mirror') ||
      event.shiftKey ||
      Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
      (term.modes?.mouseTrackingMode ?? 'none') !== 'none'
    )
      return;
    const height = screen.clientHeight;
    const rowHeight = height / term.rows;
    if (rowHeight <= 0) return;
    const bottom = viewport.scrollHeight - viewport.clientHeight;
    if (event.deltaY < 0 ? viewport.scrollTop <= 0 : viewport.scrollTop >= bottom) return;
    const { lines } = wheelScrollLines(event.deltaY, event.deltaMode, rowHeight, term.rows, 0);
    viewport.scrollTop += event.deltaMode === 0 ? event.deltaY : lines * rowHeight;
    event.preventDefault();
    event.stopPropagation();
  };
  viewport.addEventListener('wheel', wheel, { capture: true, passive: false });
  return () => {
    writes.dispose();
    observer.disconnect();
    viewport.removeEventListener('wheel', wheel, true);
  };
}

export function proposeInOwnerLayout(
  host: HTMLElement,
  fit: Pick<FitAddon, 'proposeDimensions'>,
): TermGeometry | undefined {
  const scroller = host.closest<HTMLElement>('.terminal-grid-scroll');
  const hint = scroller?.parentElement?.querySelector<HTMLElement>(':scope > .terminal-size-hint');
  const display = hint?.style.display ?? '';
  const overflowX = scroller?.style.overflowX ?? '';
  const overflowY = scroller?.style.overflowY ?? '';
  const scrollbarGutter = scroller?.style.scrollbarGutter ?? '';
  // Measure the grid the new owner will have, before the server accepts the claim and React clears the hint.
  if (hint) hint.style.display = 'none';
  if (scroller) {
    scroller.style.overflowX = 'hidden';
    scroller.style.overflowY = 'hidden';
    scroller.style.scrollbarGutter = 'auto';
  }
  try {
    return fit.proposeDimensions();
  } finally {
    if (hint) hint.style.display = display;
    if (scroller) {
      scroller.style.overflowX = overflowX;
      scroller.style.overflowY = overflowY;
      scroller.style.scrollbarGutter = scrollbarGutter;
    }
  }
}

export function bindGridInput(
  host: HTMLElement,
  term: Pick<Terminal, 'onData' | 'element' | 'modes' | 'rows' | 'buffer' | 'onWriteParsed'>,
  input: GridView['input'],
): () => void {
  const disposeScroll = bindGridScroll(host, term);
  let pointerEvent: Event | undefined;
  let pointerDown = false;
  const markPointer = (event: Event) => {
    pointerEvent = event;
  };
  const down = (event: MouseEvent) => {
    pointerDown = true;
    markPointer(event);
  };
  const up = (event: MouseEvent) => {
    if (pointerDown) markPointer(event);
    pointerDown = false;
  };
  // xterm synchronously emits cursor keys for wheel events and Alt+click, as well as key presses.
  host.addEventListener('wheel', markPointer, { capture: true, passive: true });
  host.addEventListener('mousedown', down, true);
  const doc = host.ownerDocument;
  doc.addEventListener('mouseup', up, true);
  const subscription = term.onData((data) =>
    input(data, pointerEvent?.eventPhase ? 'pointer' : undefined),
  );
  return () => {
    subscription.dispose();
    disposeScroll?.();
    host.removeEventListener('wheel', markPointer, true);
    host.removeEventListener('mousedown', down, true);
    doc.removeEventListener('mouseup', up, true);
  };
}

const gridViews = new Map<string, GridView>();

export function registerGridView(key: string, view: GridView): () => void {
  gridViews.set(key, view);
  return () => {
    if (gridViews.get(key) === view) gridViews.delete(key);
  };
}

export function gridViewOf(key: string): GridView | undefined {
  return gridViews.get(key);
}
