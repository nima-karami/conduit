import type { Segment } from './skeleton';

const LINES = [0.17, 0.46, 0.64, 0.55, 0.15, 0, 0.43, 0.38, 0.47, 0.36, 0.61, 0.19];

export function terminalShape(width: number, height: number): Segment[] {
  const lines: Segment[] = [];
  const column = Math.min(width - 32, 640);
  for (let y = 18, row = 0; row < LINES.length && y + 8 <= height - 8; y += 18, row++) {
    const indent = row >= 6 && row <= 9 ? column * 0.07 : 0;
    if (LINES[row] > 0) lines.push([16 + indent, y, column * LINES[row], 8]);
  }
  return lines;
}
