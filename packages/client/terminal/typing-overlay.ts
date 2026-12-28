import { type InputBoxPrompt, inputBoxTop } from '@conduit/workspace/input-box-rows';
import type { IBufferCell, Terminal } from '@xterm/xterm';
import type { TerminalEvent } from '../host/remote-session';
import { cursorLine, lineCells, rowViews } from './terminal-line';
import { createPicture, createTypingPrediction, type PredictedLine } from './typing-prediction';

const ANSI = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

function backgroundOf(term: Terminal, cell: IBufferCell): string {
  if (cell.isBgDefault()) return '';
  const color = cell.getBgColor();
  if (cell.isBgRGB()) return `#${color.toString(16).padStart(6, '0')}`;
  if (color < 16) return term.options.theme?.[ANSI[color]] ?? '';
  if (color >= 232) return `rgb(${Array(3).fill(8 + (color - 232) * 10)})`;
  const level = (step: number) => (step ? 55 + step * 40 : 0);
  const cube = color - 16;
  return `rgb(${[Math.floor(cube / 36), Math.floor(cube / 6) % 6, cube % 6].map(level)})`;
}

/** Draws in place of the terminal's own cells, which are cut out: the surface behind may be see-through. */
function createOverlay(term: Terminal, screen: HTMLElement) {
  const doc = screen.ownerDocument;
  const layer = doc.createElement('div');
  layer.className = 'typing-overlay';
  layer.setAttribute('aria-hidden', 'true');
  layer.hidden = true;
  screen.append(layer);
  let cut: HTMLElement[] = [];
  function clear() {
    if (layer.hidden) return;
    layer.hidden = true;
    layer.replaceChildren();
    for (const element of cut) element.style.clipPath = '';
    cut = [];
  }
  return {
    draw(line: PredictedLine | null, viewportY: number) {
      const buf = term.buffer.active;
      const y = line ? line.row - viewportY : -1;
      const source = line && buf.getLine(line.row);
      const width = screen.clientWidth / term.cols;
      const height = screen.clientHeight / term.rows;
      if (!line || !source || y < 0 || y >= term.rows || !width || !height) return clear();
      const { theme } = term.options;
      const focused = doc.hasFocus() && doc.activeElement === term.textarea;
      const cell = buf.getNullCell();
      const spans: HTMLElement[] = [];
      for (let x = line.from; x < line.to; x++) {
        source.getCell(x, cell);
        const span = doc.createElement('span');
        span.textContent = line.cells[x];
        span.style.left = `${(x - line.from) * width}px`;
        span.style.width = `${width}px`;
        span.style.background = backgroundOf(term, cell);
        if (x === line.col) {
          if (focused) {
            span.style.background = theme?.cursor ?? '';
            span.style.color = theme?.cursorAccent ?? '';
          } else span.style.boxShadow = `inset 0 0 0 1px ${theme?.cursor ?? 'currentColor'}`;
        }
        spans.push(span);
      }
      const left = line.from * width;
      const right = line.to * width;
      const top = y * height;
      Object.assign(layer.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${right - left}px`,
        height: `${height}px`,
        lineHeight: `${height}px`,
        color: theme?.foreground ?? '',
        fontFamily: term.options.fontFamily ?? '',
        fontSize: `${term.options.fontSize}px`,
        fontWeight: String(term.options.fontWeight ?? 'normal'),
      });
      layer.replaceChildren(...spans);
      layer.hidden = false;
      const hole = `path(evenodd, "M0 0H${screen.clientWidth}V${screen.clientHeight}H0Z M${left} ${top}H${right}V${top + height}H${left}Z")`;
      // Looked up each time: the WebGL addon swaps its canvas in and out.
      const drawn = [
        ...screen.querySelectorAll<HTMLElement>(':scope > canvas, :scope > .xterm-rows'),
      ];
      for (const element of cut) if (!drawn.includes(element)) element.style.clipPath = '';
      for (const element of drawn) element.style.clipPath = hole;
      cut = drawn;
    },
    dispose() {
      clear();
      layer.remove();
    },
  };
}

/**
 * Shows what is typed to another machine at once instead of a round trip later. Nothing is written
 * to the terminal: its buffer holds only what the machine sent. Call after `term.open`, and only for
 * a terminal of another machine: it looks at every picture.
 */
export function bindTypingOverlay(
  term: Terminal,
  events: (listener: (event: TerminalEvent) => void) => () => void,
  prompt: () => InputBoxPrompt | undefined,
): () => void {
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!screen) return () => {};
  const typing = createTypingPrediction();
  const overlay = createOverlay(term, screen);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The line in the picture on screen. The buffer can be ahead of it, by a frame or for as long as a program holds
   * its redraw back (mode 2026); what is drawn over the picture has to change with the picture.
   */
  const picture = createPicture(typing);
  let viewportY = 0;
  function look() {
    const { cols, rows } = term;
    const at = cursorLine(term);
    const views = at && rowViews(term);
    const inBox = (row: number) =>
      !!views && inputBoxTop(views, row, { cols, rows, prompt: prompt() }) !== null;
    picture.look(
      at && { ...at, agentBox: inBox(at.row) },
      (row) => (inBox(row) ? lineCells(term, row) : null),
      performance.now(),
    );
    viewportY = term.buffer.active.viewportY;
  }
  function update(now = performance.now()) {
    overlay.draw(typing.predicted(), viewportY);
    clearTimeout(timer);
    // A wrong guess must go even if the program draws nothing more.
    const times = typing.waiting() ? [typing.due(now), picture.due(now)] : [];
    const due = Math.min(...times.filter((time) => time !== null));
    timer = due === Infinity ? undefined : setTimeout(check, due - now + 1);
  }
  /** One reading of the clock for both: what falls due between two would be settled by neither. */
  function check() {
    const now = performance.now();
    const line = picture.line(now);
    if (line) typing.check(line, now);
    update(now);
  }
  function rendered() {
    look();
    if (typing.waiting()) check();
  }
  function reset() {
    typing.reset();
    update();
  }
  const off = events((event) => {
    switch (event.t) {
      case 'typing': {
        const line = picture.line(performance.now());
        if (!line) return;
        typing.typed(event.data, event.seq, line);
        // Not `update`: it replaces the timer of what is due by now.
        return check();
      }
      case 'typed': {
        const now = performance.now();
        const line = picture.line(now);
        if (line) typing.handled(event.seq, line, now);
        return check();
      }
      case 'control':
        return event.you ? undefined : reset();
      case 'unsent':
      case 'refused':
      case 'ended':
      case 'snapshot':
        return reset();
    }
  });
  look();
  const subscriptions = [term.onRender(rendered), term.onResize(reset)];
  return () => {
    off();
    clearTimeout(timer);
    for (const subscription of subscriptions) subscription.dispose();
    overlay.dispose();
  };
}
