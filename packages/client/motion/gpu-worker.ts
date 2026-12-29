// Says once when the graphics card has nothing left to do before the panels can be drawn (./gpu-ready.ts).
import { compileShapes } from './shapes';

try {
  compileShapes(new OffscreenCanvas(1, 1));
} finally {
  postMessage(null);
}
