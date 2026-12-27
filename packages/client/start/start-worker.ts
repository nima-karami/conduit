// Draws the waiting logo into the start screen's canvas (./start-screen.ts).
import { drawLogo, type Logo, loadLogo } from '../loading/logo';

interface Begin {
  canvas: OffscreenCanvas;
  bitmap: ImageBitmap;
  /** When it begins to move, on the clock that window and worker share. */
  since: number;
  scale: number;
}

let still = false;
let drawStill: (() => void) | null = null;

async function begin({ canvas, bitmap, since, scale }: Begin) {
  const logo: Logo = await loadLogo(bitmap);
  drawStill = () => drawLogo(canvas, logo, 132, 0, { still: true, scale });
  drawStill();
  const frame = () => {
    if (still) return;
    const seconds = (performance.timeOrigin + performance.now() - since) / 1000;
    if (seconds > 0) drawLogo(canvas, logo, 132, seconds, { scale });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

addEventListener('message', ({ data }: MessageEvent<Begin | 'still'>) => {
  if (data !== 'still') return void begin(data);
  still = true;
  drawStill?.();
});
