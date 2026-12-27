// The place of an icon: two drops that meet and part, in the colour of the control's text.
import { clamp } from './ramp';

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The distance to two circles that run into each other. */
function merged(a: number, b: number): number {
  const k = 0.16;
  const h = clamp(0.5 + (0.5 * (b - a)) / k);
  return mix(b, a, h) - k * h * (1 - h);
}

export function drawDrop(
  canvas: HTMLCanvasElement,
  size: number,
  seconds: number,
  still: boolean,
): void {
  const ratio = Math.min(3, (window.devicePixelRatio || 1) * 1.5);
  const side = Math.round(size * ratio);
  if (canvas.width !== side || canvas.height !== side) {
    canvas.width = side;
    canvas.height = side;
  }
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(side, side);
  const turn = seconds * 5;
  const apart = 0.5 + 0.5 * Math.sin(seconds * 3.6);
  const reach = still ? 0 : 0.27 * apart;
  const x1 = 0.5 + Math.cos(turn) * reach;
  const y1 = 0.5 + Math.sin(turn) * reach;
  const r1 = mix(0.27, 0.17, apart);
  const r2 = mix(0.27, 0.13, apart);
  for (let j = 0, i = 0; j < side; j++) {
    for (let k = 0; k < side; k++, i += 4) {
      const x = (k + 0.5) / side;
      const y = (j + 0.5) / side;
      const distance = merged(
        Math.hypot(x - x1, y - y1) - r1,
        Math.hypot(x - (1 - x1), y - (1 - y1)) - r2,
      );
      image.data[i + 3] = clamp(0.5 - distance * side) * 255;
    }
  }
  context.putImageData(image, 0, 0);
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = getComputedStyle(canvas).color;
  context.fillRect(0, 0, side, side);
  context.globalCompositeOperation = 'source-over';
}
