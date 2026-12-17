import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import { isCountedInput } from '../src/conduit-mcp/draft-input';
import type { SizeOwnerState } from '../src/contracts/terminal-size';
import type { TermGeometry } from '../src/protocol';
import { sizeDiffers } from './terminal-conpty';

export const MIN_MIRROR_SCALE = 0.7;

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

export function legacyOwner(
  grid: TermGeometry,
  claimed: TermGeometry | null,
  machineName: string,
): SizeOwnerState {
  return claimed && !sizeDiffers(grid, claimed)
    ? { owner: 'you', name: null }
    : { owner: 'other', name: machineName };
}

export interface GridView {
  readonly owner: SizeOwnerState;
  apply(size: TermGeometry, owner: SizeOwnerState): void;
  refit(): void;
  input(data: string): void;
  claim(): void;
  dispose(): void;
}

export function createGridView(o: {
  term: Pick<Terminal, 'cols' | 'rows' | 'resize' | 'options'>;
  fit: Pick<FitAddon, 'fit' | 'proposeDimensions'>;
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
  let claimPending = false;
  let alive = true;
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

  const fitAndReport = (claim: boolean) => {
    term.options.fontSize = o.chosenFontSize();
    fit.fit();
    o.report({ cols: term.cols, rows: term.rows }, claim);
  };

  const claim = () => {
    if (!alive || !o.visible()) return;
    claimPending = true;
    fitAndReport(true);
  };

  return {
    get owner() {
      return owner;
    },
    apply(size, nextOwner) {
      if (!alive) return;
      grid = size;
      owner = nextOwner;
      claimPending = false;
      if (owner.owner !== 'you') {
        mirror();
        return;
      }
      term.options.fontSize = o.chosenFontSize();
      if (sizeDiffers(term, size)) term.resize(size.cols, size.rows);
      notify(false);
    },
    refit() {
      if (!alive || !o.visible()) return;
      if (owner.owner === 'you') fitAndReport(false);
      else if (!claimPending) mirror();
    },
    input(data) {
      if (!alive) return;
      if (owner.owner !== 'you' && !claimPending && isCountedInput(data)) claim();
      o.send(data);
    },
    claim,
    dispose() {
      alive = false;
    },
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
