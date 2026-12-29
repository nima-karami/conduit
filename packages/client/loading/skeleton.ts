import { terminalShape } from './terminal-shape';

export type Kind =
  | 'terminal'
  | 'code'
  | 'review'
  | 'rows'
  | 'history'
  | 'changes'
  | 'folders'
  | 'text'
  | 'picture'
  | 'page'
  | 'settings';

export type Segment = readonly [
  x: number,
  y: number,
  width: number,
  height: number,
  strength?: number,
];

/** Uneven, as text is, and the same every time. */
const LENGTHS = [0.5, 0.72, 0.38, 0.6, 0.82, 0.44, 0.66, 0.3, 0.56, 0.76];
const PAD = 24;
/** Lines of text don't get longer in a wider window. */
const COLUMN = 640;
/** The settings' list and controls stand closer together than lines of text run. */
const SETTINGS_COLUMN = 560;
/** Width to height of the picture in the approved drawing. */
const PICTURE = (0.68 * 480) / (0.72 * 320);

const length = (i: number) => LENGTHS[i % LENGTHS.length];

/** The middle of each row, `pitch` apart, as far as a row of height `tall` still fits. */
function rows(height: number, pitch: number, tall: number, first = pitch / 2): number[] {
  const middles: number[] = [];
  for (let y = first; y + tall / 2 < height - 6; y += pitch) middles.push(y);
  return middles;
}

type Shapes = (width: number, height: number, column: number) => Segment[];

const KINDS: Record<Kind, Shapes> = {
  terminal: terminalShape,
  code: (_, height, column) =>
    rows(height, 34, 12).flatMap((y, i): Segment[] => {
      if (i % 7 === 4) return [];
      const indent = [0, 1, 1, 2, 0, 0, 1][i % 7] * 26;
      return [[PAD + 14 + indent, y - 6, (column - 14 - indent) * length(i), 12]];
    }),
  review: (_, height, column) =>
    rows(height, 34, 12).flatMap((y, i): Segment[] => {
      if (i % 5 === 1) return [];
      const heading = i === 0;
      return [[PAD + (heading ? 0 : 14), y - 6, column * (heading ? 0.34 : length(i + 3)), 12]];
    }),
  rows: (_, height, column) =>
    rows(height, 54, 24).flatMap((y, i): Segment[] => [
      [PAD, y - 12, 24, 24],
      [PAD + 42, y - 6, column * length(i + 1) * 0.62, 12],
    ]),
  history: (_, height, column) =>
    rows(height, 46, 14).flatMap((y, i): Segment[] => [
      [PAD, y - 7, 14, 14],
      [PAD + 34, y - 6, column * length(i + 6) * 0.8, 12],
    ]),
  changes: (_, height, column) =>
    rows(height, 40, 16).flatMap((y, i): Segment[] => [
      [PAD, y - 8, 16, 16, 0.8],
      [PAD + 30, y - 6, column * length(i + 4) * 0.6, 12],
      [PAD + column - 34, y - 6, 34, 12, 0.6],
    ]),
  folders: (_, height, column) =>
    rows(height, 32, 14).flatMap((y, i): Segment[] => {
      const indent = [0, 1, 1, 2, 2, 1, 0, 1][i % 8] * 22;
      return [
        [PAD + indent, y - 7, 14, 14, 0.8],
        [PAD + indent + 24, y - 6, column * length(i + 2) * 0.45, 12],
      ];
    }),
  text: (_, height, column) => [
    [PAD, 26, column * 0.5, 20],
    ...rows(height, 32, 12, 78).flatMap((y, i): Segment[] =>
      i % 5 === 3 ? [] : [[PAD, y - 6, column * (0.5 + length(i) * 0.5), 12]],
    ),
  ],
  picture: (width, height) => {
    const wide = Math.min(width * 0.68, height * 0.72 * PICTURE);
    const tall = Math.min(height * 0.72, wide / PICTURE);
    return [[(width - wide) / 2, (height - tall) / 2, wide, tall, 0.6]];
  },
  page: (width, height) => {
    const tallest = height * 0.92;
    // A narrow box has no room for wide margins.
    const paper = Math.max(Math.min(width - 120, tallest), Math.min(width / 2, tallest));
    const left = (width - paper) / 2;
    const inset = Math.min(28, paper / 8);
    return [
      [left, 22, paper, height - 22, 0.4],
      ...rows(height, 38, 12, 74).map((y, i): Segment => {
        const share = i === 0 ? 0.55 : 0.6 + length(i) * 0.4;
        return [left + inset, y - 6, (paper - 2 * inset) * share, 12, 0.6];
      }),
    ];
  },
  settings: (width, height) => {
    const side = Math.min(200, width * 0.24);
    const left = PAD + side + 22;
    const column = Math.min(width - PAD - left, SETTINGS_COLUMN);
    return [
      ...rows(height, 38, 12)
        .slice(0, 6)
        .map((y, i): Segment => [PAD, y - 6, side * (0.5 + length(i) * 0.4), 12, 0.7]),
      ...rows(height, 50, 18).flatMap((y, i): Segment[] => [
        [left, y - 6, Math.min(column * length(i + 5) * 0.7, column - 54), 12],
        [left + column - 44, y - 9, 44, 18, 0.7],
      ]),
    ];
  },
};

/** Rough shapes of a kind of content. It never knows the content itself. */
export function skeleton(kind: Kind, width: number, height: number): Segment[] {
  const column = Math.min(width - 2 * PAD, COLUMN);
  // A box too small for a shape leaves it out: a corner can't have a negative radius.
  return KINDS[kind](width, height, column).filter(([, , wide, tall]) => wide > 0 && tall > 0);
}
