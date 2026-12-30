// One slow field of waves bends the skeleton; the same field, frozen into a map, bends the real
// content while it comes to rest. Drawn at a third of the size, on the CPU.
import { clamp } from './ramp';
import type { Segment } from './skeleton';

/** CSS px to one drawn pixel. */
const CELL = 3;
/** The waves are at least 100 px long, so they are worked out at every NET-th cell and joined by
    straight lines. */
const NET = 4;
/** How far a wave of strength one moves what is under it, in CSS px. */
export const BEND = 5.2;
/** [length in px, direction in degrees, speed, strength] */
const WAVES = [
  [250, 24, 0.62, 1],
  [182, -48, 0.8, 0.8],
  [139, 103, 0.95, 0.62],
  [318, 163, 0.5, 0.9],
  [104, 58, 1.1, 0.3],
].map(([length, degrees, speed, strength]) => {
  const k = (2 * Math.PI) / length;
  const angle = (degrees * Math.PI) / 180;
  return { kx: k * Math.cos(angle), ky: k * Math.sin(angle), speed, amplitude: strength / k };
});
/** [radius in cells, gain] of each step the shapes swell by as they melt. */
const MELTING = [
  [2, 1.5],
  [5, 2],
  [11, 2],
] as const;
export const LIGHT_RGB = [238, 120, 176] as const;
/** The colour of the light, as one pixel without its alpha (ABGR). */
const LIGHT = (LIGHT_RGB[2] << 16) | (LIGHT_RGB[1] << 8) | LIGHT_RGB[0];
/** The map that bends content has one pixel for this many CSS px. */
const MAP_CELL = 10;

/** The water lies still along the edge of its box. */
function edge(at: number, size: number): number {
  const v = clamp(Math.min(at, size - CELL - at) / 26);
  return v * v * (3 - 2 * v);
}

export interface BendMap {
  url: string;
  /** What turns the picture back into px of bend. */
  scale: number;
  /** Where the picture lies over the content. */
  box: readonly [x: number, y: number, width: number, height: number];
}

export class Water {
  /** Seconds of the waves' own time. */
  time = Math.random() * 40 + 10;
  readonly columns: number;
  readonly rows: number;
  /** The shapes' alpha, then swollen, blurred and run together: mixed as it melts. Each step is made
      when the melt first reaches it, which spreads the cost over frames of the arrival. */
  private readonly steps: Float32Array[];
  private readonly mix: Float32Array;
  private mixed = 0;
  /** Where no shape can be bent to, there is only the light to work out. */
  readonly near: Uint8Array;
  readonly netColumns: number;
  readonly netRows: number;
  readonly net: Float64Array;
  readonly netRow: Float64Array;
  readonly edgeX: Float32Array;
  readonly edgeY: Float32Array;
  /** Breaks the bands a dark gradient would show. */
  private readonly noise = Float32Array.from({ length: 997 }, () => Math.random() + 0.5);
  private image: ImageData | null = null;
  private words: Uint32Array | null = null;

  constructor(
    readonly width: number,
    readonly height: number,
    segments: readonly Segment[],
  ) {
    const columns = Math.ceil(width / CELL);
    const rows = Math.ceil(height / CELL);
    this.columns = columns;
    this.rows = rows;
    const shapes = soften(rasterise(segments, columns, rows), columns, rows);
    this.steps = [shapes];
    this.mix = new Float32Array(columns * rows);

    const reach = (axis: 'kx' | 'ky') =>
      Math.ceil(
        (BEND / CELL) * WAVES.reduce((sum, w) => sum + w.amplitude * Math.abs(w[axis]), 0),
      ) + 1;
    this.near = grow(shapes, columns, rows, reach('kx'), reach('ky'));

    this.netColumns = Math.ceil(columns / NET) + 2;
    this.netRows = Math.ceil(rows / NET) + 2;
    this.net = new Float64Array(this.netColumns * this.netRows * 3);
    this.netRow = new Float64Array(this.netColumns * 3);
    this.edgeX = Float32Array.from({ length: columns }, (_, i) => edge(i * CELL, width));
    this.edgeY = Float32Array.from({ length: rows }, (_, i) => edge(i * CELL, height));
  }

  /** The bend (two numbers) and the light at each point of a net, `gap` px apart. */
  private field(time: number, out: Float64Array, columns: number, rows: number, gap: number) {
    out.fill(0);
    for (const { kx, ky, speed, amplitude } of WAVES) {
      const bendX = amplitude * kx;
      const bendY = amplitude * ky;
      const light = amplitude * (kx * kx + ky * ky);
      const turnCos = Math.cos(kx * gap);
      const turnSin = Math.sin(kx * gap);
      let i = 0;
      for (let y = 0; y < rows; y++) {
        const phase = ky * y * gap + speed * time;
        let cos = Math.cos(phase);
        let sin = Math.sin(phase);
        for (let x = 0; x < columns; x++, i += 3) {
          out[i] += bendX * cos;
          out[i + 1] += bendY * cos;
          out[i + 2] += light * sin;
          // turned on by one step, which is far cheaper than a sine each
          const next = cos * turnCos - sin * turnSin;
          sin = sin * turnCos + cos * turnSin;
          cos = next;
        }
      }
    }
    return out;
  }

  private swollen(step: number): Float32Array {
    const { columns, rows } = this;
    for (let k = this.steps.length; k <= step; k++) {
      const [radius, gain] = MELTING[k - 1];
      this.steps[k] = swell(this.steps[0], columns, rows, radius, gain);
    }
    return this.steps[step];
  }

  /** The shapes, melted by `melt`: 0 as drawn, 1 all run together. */
  private melted(melt: number): Float32Array {
    if (melt === this.mixed) return this.mix;
    this.mixed = melt;
    const at = Math.min(2.999, melt * 3);
    const k = Math.floor(at);
    const from = this.swollen(k);
    const to = this.swollen(k + 1);
    for (let i = 0; i < this.mix.length; i++) this.mix[i] = from[i] + (to[i] - from[i]) * (at - k);
    return this.mix;
  }

  /** `amp`: how far the waves still bend. `light`, `shape`: how much of each is seen. */
  draw(canvas: HTMLCanvasElement, amp: number, light: number, shape: number, melt = 0): void {
    const { columns, rows, edgeX, edgeY, netColumns, net, netRow, near } = this;
    const noise = this.noise;
    if (canvas.width !== columns || canvas.height !== rows) {
      canvas.width = columns;
      canvas.height = rows;
      canvas.style.width = `${columns * CELL}px`;
      canvas.style.height = `${rows * CELL}px`;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    const source = melt ? this.melted(melt) : this.steps[0];
    this.field(this.time, net, netColumns, this.netRows, NET * CELL);
    this.image ??= context.createImageData(columns, rows);
    this.words ??= new Uint32Array(this.image.data.buffer);
    const out = this.words;
    const bend = (BEND * amp) / CELL;
    const maxX = columns - 1.001;
    const maxY = rows - 1.001;
    const glow = 1.05 * light;
    let i = 0;
    for (let y = 0; y < rows; y++) {
      const above = Math.floor(y / NET) * netColumns * 3;
      const down = (y % NET) / NET;
      for (let k = 0; k < netRow.length; k++) {
        netRow[k] = net[above + k] + (net[above + netColumns * 3 + k] - net[above + k]) * down;
      }
      let n = (y * 13 + i * 7) % 997;
      for (let x = 0; x < columns; x++, i++, n = n >= 990 ? n - 990 : n + 7) {
        const k = (x >> 2) * 3;
        const right = (x & 3) * 0.25;
        const still = edgeX[x] * edgeY[y];
        let lit = ((netRow[k + 2] + (netRow[k + 5] - netRow[k + 2]) * right) * 42 + 2.4) / 5.4;
        lit = lit > 0 ? lit * lit * lit * glow * (0.35 + 0.65 * still) : 0;
        const water = (0.006 + 0.085 * lit) * light;
        if (melt === 0 && near[i] === 0) {
          out[i] = LIGHT | ((water * 255 + noise[n]) << 24);
          continue;
        }
        const here = bend * still;
        let fromX = x + (netRow[k] + (netRow[k + 3] - netRow[k]) * right) * here;
        let fromY = y + (netRow[k + 1] + (netRow[k + 4] - netRow[k + 1]) * right) * here;
        fromX = fromX < 0 ? 0 : fromX > maxX ? maxX : fromX;
        fromY = fromY < 0 ? 0 : fromY > maxY ? maxY : fromY;
        const ix = fromX | 0;
        const iy = fromY | 0;
        const fx = fromX - ix;
        const p = iy * columns + ix;
        const a = source[p];
        const b = source[p + 1];
        const c = source[p + columns];
        const d = source[p + columns + 1];
        if (a + b + c + d === 0) {
          out[i] = LIGHT | ((water * 255 + noise[n]) << 24);
          continue;
        }
        const top = a + (b - a) * fx;
        const solid = top + (c + (d - c) * fx - top) * (fromY - iy);
        // the shape's own colour over the light on the water
        const bar = solid * (0.1 + 0.2 * lit) * shape;
        const under = water * (1 - solid * 0.4);
        const alpha = bar + under;
        const share = 1 / alpha;
        out[i] =
          ((alpha * 255 + noise[n]) << 24) |
          (((bar * 236 + under * 176) * share + 0.5) << 16) |
          (((bar * 222 + under * 120) * share + 0.5) << 8) |
          238;
      }
    }
    context.putImageData(this.image, 0, 0);
  }

  /** The bend as it will lie when it is still, as a picture for the content to be bent by. The
      strongest bend takes the whole range of a colour. */
  map(time: number): BendMap {
    const { width, height } = this;
    const columns = Math.ceil(width / MAP_CELL) + 1;
    const rows = Math.ceil(height / MAP_CELL) + 1;
    const edges = Array.from({ length: columns }, (_, i) => edge(i * MAP_CELL, width));
    const bends = this.field(time, new Float64Array(columns * rows * 3), columns, rows, MAP_CELL);
    let top = 0.01;
    for (let i = 0, y = 0; y < rows; y++) {
      const still = edge(y * MAP_CELL, height);
      for (let x = 0; x < columns; x++, i += 3) {
        const e = edges[x] * still;
        bends[i] *= e;
        bends[i + 1] *= e;
        top = Math.max(top, Math.abs(bends[i]), Math.abs(bends[i + 1]));
      }
    }
    const url = picture(columns, rows, (data) => {
      const scale = 127 / top;
      for (let i = 0, j = 0; j < data.length; i += 3, j += 4) {
        data[j] = 128 + bends[i] * scale;
        data[j + 1] = 128 + bends[i + 1] * scale;
        data[j + 2] = 128;
        data[j + 3] = 255;
      }
    });
    return {
      url,
      scale: ((BEND * 255) / 127) * top,
      box: [-MAP_CELL / 2, -MAP_CELL / 2, columns * MAP_CELL, rows * MAP_CELL],
    };
  }
}

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('no 2D canvas');
  return { canvas, context };
}

/** The shapes' alpha at a third of the size. */
function rasterise(segments: readonly Segment[], columns: number, rows: number): Float32Array {
  const { context } = canvasOf(columns, rows);
  context.scale(1 / CELL, 1 / CELL);
  context.fillStyle = '#fff';
  for (const [x, y, width, height, strength = 1] of segments) {
    context.globalAlpha = strength;
    context.beginPath();
    context.roundRect(x, y, width, height, Math.min(height / 2, width / 2, 7));
    context.fill();
  }
  const data = context.getImageData(0, 0, columns, rows).data;
  const alpha = new Float32Array(columns * rows);
  // A loop: Float32Array.from with a function costs several times the drawing itself.
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3] / 255;
  return alpha;
}

function picture(width: number, height: number, fill: (data: Uint8ClampedArray) => void): string {
  const { canvas, context } = canvasOf(width, height);
  const image = context.createImageData(width, height);
  fill(image.data);
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

/** Marks everything within `reachX` and `reachY` cells of a shape. Row by row, as the cells lie in
    memory. */
function grow(
  cells: Float32Array,
  width: number,
  height: number,
  reachX: number,
  reachY: number,
): Uint8Array {
  const across = new Uint8Array(cells.length);
  for (let row = 0; row < cells.length; row += width) {
    for (let x = 0, last = -1e9; x < width; x++) {
      if (cells[row + x] > 0) last = x;
      if (x - last <= reachX) across[row + x] = 1;
    }
    for (let x = width - 1, last = 1e9; x >= 0; x--) {
      if (cells[row + x] > 0) last = x;
      if (last - x <= reachX) across[row + x] = 1;
    }
  }
  const out = new Uint8Array(cells.length);
  const last = new Int32Array(width).fill(-1e9);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (across[i]) last[x] = y;
      if (y - last[x] <= reachY) out[i] = 1;
    }
  }
  last.fill(1e9);
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (across[i]) last[x] = y;
      if (last[x] - y <= reachY) out[i] = 1;
    }
  }
  return out;
}

/** Three passes of a sliding mean, `radius` cells to each side, both ways. Outside is empty. Both
    directions read the cells in the order they lie in memory, which is what makes it quick. */
function blur(cells: Float32Array, width: number, height: number, radius: number): Float32Array {
  let from = Float32Array.from(cells);
  let to = new Float32Array(cells.length);
  const span = 2 * radius + 1;
  const sums = new Float64Array(width);
  for (let pass = 0; pass < 3; pass++) {
    for (let row = 0; row < cells.length; row += width) {
      let sum = 0;
      for (let x = 0; x < Math.min(radius, width); x++) sum += from[row + x];
      for (let x = 0; x < width; x++) {
        if (x + radius < width) sum += from[row + x + radius];
        if (x > radius) sum -= from[row + x - radius - 1];
        to[row + x] = sum / span;
      }
    }
    [from, to] = [to, from];
    sums.fill(0);
    const add = (y: number, sign: number) => {
      for (let x = 0, i = y * width; x < width; x++, i++) sums[x] += sign * from[i];
    };
    for (let y = 0; y < Math.min(radius, height); y++) add(y, 1);
    for (let y = 0; y < height; y++) {
      if (y + radius < height) add(y + radius, 1);
      if (y > radius) add(y - radius - 1, -1);
      for (let x = 0, i = y * width; x < width; x++, i++) to[i] = sums[x] / span;
    }
    [from, to] = [to, from];
  }
  return from;
}

/** A 3x3 blur of weights 1 2 1, which takes the steps off the edges. */
function soften(cells: Float32Array, width: number, height: number): Float32Array {
  const across = new Float32Array(cells.length);
  for (let row = 0; row < cells.length; row += width) {
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const left = x ? cells[i - 1] : 0;
      const right = x + 1 < width ? cells[i + 1] : 0;
      across[i] = (left + 2 * cells[i] + right) / 4;
    }
  }
  const out = new Float32Array(cells.length);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const above = y ? across[i - width] : 0;
      const below = y + 1 < height ? across[i + width] : 0;
      out[i] = (above + 2 * across[i] + below) / 4;
    }
  }
  return out;
}

/** The shapes swollen and run into their neighbours. */
function swell(shapes: Float32Array, width: number, height: number, radius: number, gain: number) {
  const out = blur(shapes, width, height, radius);
  for (let i = 0; i < out.length; i++) if (out[i]) out[i] = 1 - Math.exp(-gain * out[i]);
  return out;
}

const SVG = 'http://www.w3.org/2000/svg';
let filters = 0;

function svg(name: string, attributes: Record<string, string | number>, ...children: Element[]) {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  element.append(...children);
  return element;
}

/** The two filters that bend content. The browser bends by whole pixels, which cuts steps into
    letters. The fine one bends twice, half a pixel apart, and takes the middle; the plain one is
    cheaper and serves while the blur hides the steps. */
export function bendFilter(width: number, height: number, map: BendMap) {
  const name = `still-water-${++filters}-${Math.random().toString(36).slice(2, 7)}`;
  const [x, y, mapWidth, mapHeight] = map.box;
  const displace = (by: string, result: string) =>
    svg('feDisplacementMap', {
      in: 'SourceGraphic',
      in2: by,
      scale: 0,
      xChannelSelector: 'R',
      yChannelSelector: 'G',
      result,
    });
  const offsets = ['feFuncR', 'feFuncG'].map((tag) => svg(tag, { type: 'linear', slope: 1 }));
  const build = (kind: 'plain' | 'fine') => {
    const bends = [displace('field', 'bent')];
    const twice: Element[] = [];
    if (kind === 'fine') {
      bends.push(displace('shifted', 'bent-again'));
      twice.push(
        svg('feComponentTransfer', { in: 'field', result: 'shifted' }, ...offsets),
        bends[1],
        svg('feComposite', {
          in: 'bent',
          in2: 'bent-again',
          operator: 'arithmetic',
          k2: 0.5,
          k3: 0.5,
        }),
      );
    }
    const blurred = svg('feGaussianBlur', { stdDeviation: 0 });
    const filter = svg(
      'filter',
      {
        id: `${name}-${kind}`,
        filterUnits: 'userSpaceOnUse',
        x: 0,
        y: 0,
        width,
        height,
        'color-interpolation-filters': 'sRGB',
      },
      svg('feFlood', { 'flood-color': 'rgb(128,128,128)', result: 'level' }),
      svg('feImage', {
        href: map.url,
        preserveAspectRatio: 'none',
        x,
        y,
        width: mapWidth,
        height: mapHeight,
        result: 'picture',
      }),
      svg(
        'feMerge',
        { result: 'field' },
        svg('feMergeNode', { in: 'level' }),
        svg('feMergeNode', { in: 'picture' }),
      ),
      bends[0],
      ...twice,
      blurred,
    );
    return { filter, bends, blurred, css: `url(#${name}-${kind})` };
  };
  const plain = build('plain');
  const fine = build('fine');
  const root = svg(
    'svg',
    { width: 0, height: 0, 'aria-hidden': 'true' },
    plain.filter,
    fine.filter,
  );
  root.classList.add('still-water__filter');
  document.body.append(root);

  return {
    /** `scale`: of the map. `blur`. `shift`: how far the most bent point is moved, in px.
        Returns the CSS `filter` that shows it. */
    bend(scale: number, blurred: number, shift: number): string {
      const used = blurred > 1.2 ? plain : fine;
      const pixel = clamp(shift / 2) / (window.devicePixelRatio || 1);
      for (const bent of used.bends) bent.setAttribute('scale', scale.toFixed(2));
      if (used === fine) {
        const intercept = scale > 0.1 ? ((0.5 * pixel) / scale).toFixed(5) : '0';
        for (const offset of offsets) offset.setAttribute('intercept', intercept);
        blurred = Math.max(blurred, 0.4 * pixel);
      }
      used.blurred.setAttribute('stdDeviation', blurred.toFixed(2));
      return used.css;
    },
    remove: () => root.remove(),
  };
}
