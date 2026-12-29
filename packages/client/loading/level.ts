// The still water that stands for how far a load is: two waves, one behind the other, that fill a
// bar from the left. While no share is known, the colour only sways along it.
import { clamp } from './ramp';
import { LIGHT_RGB } from './water';

/** [px the wave stands back, alpha, pace] */
const WAVES = [
  [13, 0.13, 1.1],
  [0, 0.2, 1.5],
] as const;
/** The waves were drawn for a bar this high; a lower one shows the same curve. */
const DRAWN_FOR = 60;
const colour = (alpha: number) => `rgba(${LIGHT_RGB.join(',')},${alpha})`;

export interface Level {
  /** 0 to 1. */
  share: number;
  /** 0: no share is known and only the sway shows. 1: only the fill. */
  known: number;
  /** Seconds of the waves' own time. */
  time: number;
  moving: boolean;
}

export function drawLevel(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  { share, known, time, moving }: Level,
): void {
  context.clearRect(0, 0, width, height);
  if (known < 1) {
    const centre = width * (0.5 + (moving ? 0.34 * Math.sin(time * 1.7) : 0));
    const glow = context.createRadialGradient(
      centre,
      height / 2,
      0,
      centre,
      height / 2,
      width * 0.42,
    );
    glow.addColorStop(0, colour(0.26 * (1 - known)));
    glow.addColorStop(1, colour(0));
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);
  }
  if (share < 0.004) return;
  const edge = width * share;
  const stretch = DRAWN_FOR / height;
  // Flat at both ends of the bar, where a wave would leave a gap or run over.
  const calm = moving ? clamp(Math.min(share, 1 - share) / 0.03) : 0;
  for (const [back, alpha, pace] of WAVES) {
    context.beginPath();
    context.moveTo(0, 0);
    for (let y = 0; y <= height; y++) {
      const wave =
        Math.sin((y * stretch) / 21 + time * pace) * 7 +
        Math.sin((y * stretch) / 34 - time * pace * 0.7) * 5;
      context.lineTo(edge + calm * (wave - back), y);
    }
    context.lineTo(0, height);
    context.fillStyle = colour(alpha);
    context.fill();
  }
}
