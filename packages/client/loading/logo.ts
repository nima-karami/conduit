// The Conduit logo as liquid: its own pixels are carried by a field, nothing is drawn in its place.
// Runs in a worker too.
import { ramp } from './ramp';

export interface Logo {
  image: ImageBitmap;
  /** Smaller and smaller copies, so that a small logo keeps its stripes. */
  levels: readonly Level[];
}
interface Level {
  /** The picture's size; the pixels have two empty ones around it. */
  size: number;
  width: number;
  /** RGBA with the colours multiplied by alpha, so that the edge doesn't darken. */
  pixels: Float32Array;
}
export interface LogoOptions {
  /** The exact picture, not moving. */
  still?: boolean;
  /** How liquid it is; 0 is the exact picture. */
  amp?: number;
  /** Room around the logo for it to swing into, as a part of its size. */
  pad?: number;
  /** How far its speed pulls it. */
  stretch?: number;
  /** Which way it goes, in radians. */
  angle?: number;
  /** Keeps the canvas as large as this size needs while `size` changes. */
  box?: number;
  /** The device pixel ratio. */
  scale?: number;
}

export async function loadLogo(source: ImageBitmapSource): Promise<Logo> {
  const image = await createImageBitmap(source);
  const levels: Level[] = [];
  let from: OffscreenCanvas | null = null;
  for (let size = image.width; size >= 18; size = Math.round(size * 0.8)) {
    const canvas = new OffscreenCanvas(size + 4, size + 4);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas');
    context.imageSmoothingQuality = 'high';
    if (from) context.drawImage(from, 2, 2, from.width - 4, from.height - 4, 2, 2, size, size);
    else context.drawImage(image, 2, 2, size, size);
    const data = context.getImageData(0, 0, size + 4, size + 4).data;
    const pixels = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] / 255;
      pixels[i] = data[i] * alpha;
      pixels[i + 1] = data[i + 1] * alpha;
      pixels[i + 2] = data[i + 2] * alpha;
      pixels[i + 3] = data[i + 3];
    }
    levels.push({ size, width: size + 4, pixels });
    from = canvas;
  }
  return { image, levels };
}

/** One beat of the swing, in seconds, and the rest before the first. */
const BEAT = 1.7;
const HOLD = 0.15;
const RATE = 120;
/** A drop has a few ways to swing, each a spring of [pitch, damping]: lean, tall, pear, curl, current. */
const MODES = [
  [1.9, 0.27],
  [2.35, 0.25],
  [2.8, 0.22],
  [3.5, 0.2],
  [1.5, 0.7],
] as const;

/** One slow push, a release, and they ring out. Two beats, the second the other way; both start and
    end in the exact logo. */
function recordSwing(): number[][] {
  const last = Math.round(BEAT * 2 * RATE);
  const at = MODES.map(() => 0);
  const speed = MODES.map(() => 0);
  const frames: number[][] = [];
  for (let n = 0; n <= last; n++) {
    const time = (n / RATE) % BEAT;
    const second = n / RATE >= BEAT;
    const way = second ? -0.5 : 1;
    const weaker = second ? 0.62 : 1;
    const push = ramp(0.06, 0.62, time) * (1 - ramp(0.74, 0.88, time));
    const dip = ramp(0, 0.16, time) * (1 - ramp(0.2, 0.42, time));
    const pear = ramp(0.2, 0.72, time) * (1 - ramp(0.74, 0.9, time));
    const goals = [
      way * (push - 0.35 * dip),
      (push - 0.75 * dip) * weaker,
      pear * weaker,
      way * push,
      push * (second ? 0.8 : 1),
    ];
    const end = n === last ? 0 : 1 - ramp(BEAT - 0.3, BEAT - 0.02, time);
    frames.push(at.map((value) => value * end));
    for (let step = 0; step < 4; step++) {
      MODES.forEach(([pitch, damping], i) => {
        const turn = 2 * Math.PI * pitch;
        const pull = turn * turn * (goals[i] - at[i]) - 2 * damping * turn * speed[i];
        speed[i] += pull / RATE / 4;
        at[i] += speed[i] / RATE / 4;
      });
    }
    if (time + 1 / RATE >= BEAT - 1e-6) {
      at.fill(0);
      speed.fill(0);
    }
  }
  return frames;
}

let recorded: number[][] | null = null;
function swing(seconds: number): number[] {
  recorded ??= recordSwing();
  const at = (Math.max(0, seconds - HOLD) % (BEAT * 2)) * RATE;
  const i = Math.min(recorded.length - 2, Math.floor(at));
  const next = recorded[i + 1];
  return recorded[i].map((value, mode) => value + (next[mode] - value) * (at - i));
}

/** The side of one cell of the bending net, in canvas pixels. */
const CELL = 8;

interface Scratch {
  image: ImageData;
  /** Where in the source each point of the net looks. */
  x: Float32Array;
  y: Float32Array;
}
const scratches = new WeakMap<object, Scratch>();

export function drawLogo(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  logo: Logo,
  size: number,
  seconds: number,
  { still, amp = 1, pad = 0.32, stretch = 1, angle = 0, box, scale = 1 }: LogoOptions = {},
): void {
  const ratio = Math.min(2, scale);
  const odd = box === undefined ? Math.round(size * ratio) % 2 : 0;
  const side = 2 * Math.round(((box ?? size) * (1 + 2 * pad) * ratio) / 2) + odd;
  if (canvas.width !== side || canvas.height !== side) {
    canvas.width = side;
    canvas.height = side;
  }
  if ('style' in canvas && canvas.style.width !== `${side / ratio}px`) {
    canvas.style.width = `${side / ratio}px`;
    canvas.style.height = `${side / ratio}px`;
  }
  const context = canvas.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!context) return;
  const pixels = size * ratio;
  if (still || (amp < 0.002 && Math.abs(stretch - 1) < 0.004)) {
    const corner = (side - pixels) / 2;
    context.clearRect(0, 0, side, side);
    context.imageSmoothingQuality = 'high';
    context.drawImage(logo.image, corner, corner, pixels, pixels);
    return;
  }

  let level = logo.levels[0];
  for (const smaller of logo.levels) if (smaller.size >= pixels * 0.92) level = smaller;
  const points = Math.ceil(side / CELL) + 1;
  let scratch = scratches.get(canvas);
  if (scratch?.image.width !== side) {
    scratch = {
      image: context.createImageData(side, side),
      x: new Float32Array(points * points),
      y: new Float32Array(points * points),
    };
    scratches.set(canvas, scratch);
  }
  bendNet(scratch, points, side, pixels, level, seconds, amp, stretch, angle);
  carry(scratch, points, side, level);
  context.putImageData(scratch.image, 0, 0);
}

function bendNet(
  { x: atX, y: atY }: Scratch,
  points: number,
  side: number,
  pixels: number,
  level: Level,
  seconds: number,
  amp: number,
  stretch: number,
  angle: number,
): void {
  const [lean, tall, pear, curl, current] = swing(seconds).map((value) => value * amp);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const unit = 2 / pixels;
  const half = level.size / 2;
  const scaleY = 1 + 0.17 * tall;
  const scaleX = 1 / Math.sqrt(scaleY) / (1 + 0.02 * tall);
  const flow = seconds * 4.2;
  for (let row = 0, i = 0; row < points; row++) {
    for (let column = 0; column < points; column++, i++) {
      // -1..1 across the logo
      let x = (column * CELL + 0.5 - side / 2) * unit;
      let y = (row * CELL + 0.5 - side / 2) * unit;
      if (stretch !== 1) {
        let along = x * cos + y * sin;
        let across = y * cos - x * sin;
        const tail = ramp(0.6, -1.6, along);
        const pull = stretch - 1;
        along /= 1 + pull * (0.7 + 0.5 * tail);
        across *= Math.sqrt(1 + pull * 0.8) * (1 + pull * 0.25 * tail);
        x = along * cos - across * sin;
        y = along * sin + across * cos;
      }
      // the whole drop drifts
      x -= 0.05 * lean;
      y += 0.05 * tall;
      // foot heavy, head free
      const foot = 0.5 - 0.5 * y;
      x -= lean * 0.2 * (foot * foot * 1.15 - 0.22);
      y -= lean * 0.07 * x;
      // swells low, thins above
      y /= scaleY;
      x /= scaleX * (1 + pear * 0.17 * y);
      y -= pear * 0.05 * (1 - x * x);
      const inner = Math.max(0, 1 - Math.min(1.6, x * x + y * y) * 0.55);
      x += curl * 0.04 * Math.sin(3.1 * y + 0.6);
      y += curl * 0.05 * Math.sin(2.7 * x - 0.4);
      // the current inside, seen in the stripes
      y += current * 0.062 * Math.sin(3.4 * x - flow) * inner;
      x += current * 0.04 * Math.sin(3.9 * y + flow * 0.8) * inner;
      atX[i] = x * half + level.width / 2 - 0.5;
      atY[i] = y * half + level.width / 2 - 0.5;
    }
  }
}

/** Fills each cell of the net with the source pixels its corners point at. */
function carry({ image, x, y }: Scratch, points: number, side: number, level: Level): void {
  const out = image.data;
  const source = level.pixels;
  const edge = level.width - 1;
  out.fill(0);
  for (let row = 0; row < points - 1; row++) {
    for (let column = 0; column < points - 1; column++) {
      const i = row * points + column;
      const x0 = x[i];
      const x1 = x[i + 1];
      const x2 = x[i + points];
      const x3 = x[i + points + 1];
      const y0 = y[i];
      const y1 = y[i + 1];
      const y2 = y[i + points];
      const y3 = y[i + points + 1];
      if (Math.max(x0, x1, x2, x3) < 0 || Math.min(x0, x1, x2, x3) > edge) continue;
      if (Math.max(y0, y1, y2, y3) < 0 || Math.min(y0, y1, y2, y3) > edge) continue;
      const right = Math.min(side, column * CELL + CELL);
      const bottom = Math.min(side, row * CELL + CELL);
      for (let py = row * CELL, step = 0; py < bottom; py++, step++) {
        const down = step / CELL;
        let u = x0 + (x2 - x0) * down;
        let v = y0 + (y2 - y0) * down;
        const du = (x1 + (x3 - x1) * down - u) / CELL;
        const dv = (y1 + (y3 - y1) * down - v) / CELL;
        let to = (py * side + column * CELL) * 4;
        for (let px = column * CELL; px < right; px++, u += du, v += dv, to += 4) {
          if (u < 0 || v < 0 || u >= edge || v >= edge) continue;
          const iu = Math.floor(u);
          const iv = Math.floor(v);
          const fu = u - iu;
          const fv = v - iv;
          const p = (iv * level.width + iu) * 4;
          const q = p + level.width * 4;
          const a = (1 - fu) * (1 - fv);
          const b = fu * (1 - fv);
          const c = (1 - fu) * fv;
          const d = fu * fv;
          const alpha =
            source[p + 3] * a + source[p + 7] * b + source[q + 3] * c + source[q + 7] * d;
          if (alpha < 0.5) continue;
          const solid = alpha > 254.4;
          const unmultiply = solid ? 1 : 255 / alpha;
          for (let channel = 0; channel < 3; channel++) {
            out[to + channel] =
              (source[p + channel] * a +
                source[p + 4 + channel] * b +
                source[q + channel] * c +
                source[q + 4 + channel] * d) *
              unmultiply;
          }
          out[to + 3] = solid ? 255 : alpha;
        }
      }
    }
  }
}
