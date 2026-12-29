/**
 * A mark that goes on moving the same way is shown as a film: every picture of its loop drawn once,
 * side by side, and moved past a window by a stepped transform. The compositor runs those by
 * itself, so a working mark asks nothing of the main thread. Moving the drawing's own parts there
 * costs a style, layout and paint pass for each picture.
 */
import {
  HOP_AIR_S,
  HOP_EVERY_S,
  loopOf,
  type MarkFigure,
  type MarkState,
  type Pose,
  pose,
} from './pose';

interface Reel {
  readonly cols: number;
  readonly rows: number;
  readonly pictures: readonly string[];
}
const COLS: Record<Exclude<MarkFigure, 'plain'>, Partial<Record<MarkState, readonly number[]>>> = {
  // A row is one of its steps; the rows differ in where it looks.
  claude: { working: [14, 12], needs_you: [10, 10] },
  codex: { working: [10, 8], needs_you: [10, 10] },
};

const reels = new Map<string, Reel>();
const sheets = new Set<string>();
/** Reading a reel's keyframes takes a browser about 1 ms; a copy of what it has read is free. */
const effects = new Map<string, KeyframeEffect>();

function reelOf(
  svg: SVGSVGElement,
  figure: Exclude<MarkFigure, 'plain'>,
  state: MarkState,
  draw: (host: Element, pose: Pose) => void,
): Reel | null {
  const [cols, rows] = COLS[figure][state] ?? [];
  const seconds = loopOf(state, figure);
  if (!cols || !rows || !seconds) return null;
  const key = `${figure}-${state}`;
  let reel = reels.get(key);
  if (!reel) {
    const pictures = Array.from({ length: cols * rows }, (_, i) => {
      const picture = svg.cloneNode(true) as SVGSVGElement;
      draw(picture, pose(figure, state, ((i + 0.5) / (cols * rows)) * seconds));
      return picture.innerHTML;
    });
    reel = { cols, rows, pictures };
    reels.set(key, reel);
  }
  return reel;
}

/** Room for a hop, in whole pixels so that the film's pixels are the drawing's. */
const marginOf = (size: number) => Math.ceil(size / 3);

/**
 * An image knows nothing of the page's variables. Each is read once: a reel names them hundreds of
 * times, and reading one can go through every element above. The reels serve all marks, so the
 * colours are those of the page.
 */
function resolved(markup: string): string {
  const style = getComputedStyle(document.documentElement);
  const values = new Map<string, string>();
  return markup.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
    const value = values.get(name) ?? style.getPropertyValue(name).trim();
    values.set(name, value);
    return value;
  });
}

function addSheet(name: string, css: () => string) {
  if (sheets.has(name)) return;
  sheets.add(name);
  const sheet = document.createElement('style');
  sheet.textContent = css();
  document.head.append(sheet);
}

/**
 * The main thread wakes at the end of every round of an animation to say so, and works out a share
 * of a box or a variable at every step. So a round holds many loops, and all of it is in pixels.
 */
const LOOPS = 8;
/** `stops` are the shares of one loop at which something changes, with what is said there. */
const rounds = (stops: readonly (readonly [number, Keyframe])[], end: Keyframe): Keyframe[] => [
  ...Array.from({ length: LOOPS }, (_, loop) =>
    stops.map(([at, says]) => ({ ...says, offset: (loop + at) / LOOPS })),
  ).flat(),
  { ...end, offset: 1 },
];

function reelSheet(name: string, reel: Reel, size: number): string {
  const margin = marginOf(size);
  const cell = size + 2 * margin;
  const width = cell * reel.cols;
  const height = cell * reel.rows;
  const pictures = reel.pictures.map((picture, i) => {
    const x = (i % reel.cols) * cell + margin;
    const y = Math.floor(i / reel.cols) * cell + margin;
    return `<g transform="translate(${x} ${y}) scale(${size / 24})">${picture}</g>`;
  });
  const image = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${pictures.join('')}</svg>`;
  return `[data-reel="${name}"]{width:${cell}px;height:${cell}px;margin:-${margin}px}
[data-reel="${name}"]>i{width:${width}px;height:${height}px;background-image:url("data:image/svg+xml,${encodeURIComponent(resolved(image))}")}`;
}

function reelFrames(reel: Reel, size: number): Keyframe[] {
  const cell = size + 2 * marginOf(size);
  const at = (x: number, row: number) => ({ transform: `translate(${-x}px,${-row * cell}px)` });
  const stops = Array.from({ length: reel.rows }, (_, row) => [
    [row / reel.rows, { ...at(0, row), easing: `steps(${reel.cols})` }] as const,
    // A hair early, so that no moment has two stops to choose from. A frame can fall in between, and
    // has to show the next row already: past the end of this one the sheet is empty.
    [
      (row + 1) / reel.rows - 0.00001,
      { ...at(cell * reel.cols, row), easing: 'step-start' },
    ] as const,
  ]).flat();
  return rounds(stops, at(0, 0));
}

const RISE = 'cubic-bezier(.33,.67,.67,1)';
const FALL = 'cubic-bezier(.33,0,.67,.33)';
/** An icon of another program only moves as a whole: a bob, or a hop and a wait. */
function plainFrames(state: MarkState, size: number): Keyframe[] {
  const up = (units: number) => ({
    transform: `translateY(${((-units * size) / 24).toFixed(2)}px)`,
  });
  const down = HOP_AIR_S / HOP_EVERY_S;
  return rounds(
    state === 'working'
      ? [
          [0, { ...up(0), easing: RISE }],
          [0.5, { ...up(1.8), easing: FALL }],
        ]
      : [
          [0, { ...up(0), easing: RISE }],
          [down / 2, { ...up(5.2), easing: FALL }],
          [down, up(0)],
        ],
    up(0),
  );
}

export interface Film {
  readonly state: MarkState;
  /** Out of view it stands still; back in view it is where it would have been. */
  seen(inView: boolean): void;
  end(): void;
}

/** Null for a state that is no loop. `at` is the moment of the loop to come in at. */
export function startFilm(
  host: HTMLElement,
  figure: MarkFigure,
  state: MarkState,
  size: number,
  at: number,
  draw: (host: Element, pose: Pose) => void,
): Film | null {
  const seconds = loopOf(state, figure);
  if (!seconds) return null;
  const name = `mark-${figure}-${state}-${size}`;
  const began = performance.now() - (at % seconds) * 1000;
  // Not a CSS animation: that starts over whenever its element is put back into the page, and React
  // does so to every row that another one moves up past.
  const play = (element: HTMLElement, frames: () => Keyframe[]): Animation | undefined => {
    if (typeof KeyframeEffect !== 'function') return undefined;
    let read = effects.get(name);
    if (!read) {
      read = new KeyframeEffect(null, frames(), {
        duration: seconds * LOOPS * 1000,
        iterations: Number.POSITIVE_INFINITY,
      });
      effects.set(name, read);
    }
    const effect = new KeyframeEffect(read);
    effect.target = element;
    const run = new Animation(effect);
    run.startTime = began;
    return run;
  };
  // Nobody runs a script animation of what is not rendered but the main thread, at every frame.
  const seen = (run: Animation | undefined) => (inView: boolean) => {
    if (!run) return;
    if (inView) run.startTime = began;
    else run.pause();
  };
  const svg = host.querySelector('svg');
  const body = host.querySelector<HTMLElement>('.live-mark__body');
  if (figure === 'plain' || !svg) {
    if (!body) return null;
    const run = play(body, () => plainFrames(state, size));
    return { state, seen: seen(run), end: () => run?.cancel() };
  }
  const reel = reelOf(svg, figure, state, draw);
  if (!reel) return null;
  addSheet(name, () => reelSheet(name, reel, size));
  const film = document.createElement('span');
  film.className = 'live-mark__film';
  film.dataset.reel = name;
  const sheet = film.appendChild(document.createElement('i'));
  host.dataset.film = '';
  host.append(film);
  const run = play(sheet, () => reelFrames(reel, size));
  return {
    state,
    seen: seen(run),
    end() {
      run?.cancel();
      film.remove();
      delete host.dataset.film;
    },
  };
}
