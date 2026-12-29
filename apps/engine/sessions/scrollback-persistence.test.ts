import { describe, expect, it } from 'vitest';
import {
  appendScrollback,
  appendToRing,
  attachReplay,
  coldReplay,
  type PersistedScrollback,
  REPLAY_MODE_NEUTRALIZER,
  restoreScrollback,
  ringFrom,
  SCROLLBACK_CAP_BYTES,
  type ScrollbackRing,
  scrollbackReplayPadding,
  serializeScrollback,
} from './scrollback-persistence';

const A = { cols: 120, rows: 30 };
const B = { cols: 90, rows: 20 };

describe('scrollback-persistence', () => {
  it('accumulates chunks below the cap', () => {
    let s = '';
    s = appendScrollback(s, 'foo', SCROLLBACK_CAP_BYTES);
    s = appendScrollback(s, 'bar', SCROLLBACK_CAP_BYTES);
    expect(s).toBe('foobar');
  });

  it('keeps only the trailing cap chars (newest-wins) when over cap', () => {
    const cap = 10;
    let s = '';
    s = appendScrollback(s, '0123456789', cap);
    s = appendScrollback(s, 'ABCDE', cap);
    expect(s.length).toBe(cap);
    expect(s).toBe('56789ABCDE');
  });

  it('truncates a single chunk larger than the cap to its trailing bytes', () => {
    const cap = 4;
    const s = appendScrollback('', 'abcdefgh', cap);
    expect(s).toBe('efgh');
  });

  describe('appendToRing', () => {
    it('extends the last segment while the size is unchanged', () => {
      let ring: ScrollbackRing = [];
      ring = appendToRing(ring, 'foo', A, 100);
      ring = appendToRing(ring, 'bar', { ...A }, 100);
      expect(ring).toEqual([{ data: 'foobar', geometry: A }]);
    });

    it('starts a new segment when the size changes, and again when it changes back', () => {
      let ring: ScrollbackRing = [];
      ring = appendToRing(ring, 'a', A, 100);
      ring = appendToRing(ring, 'b', B, 100);
      ring = appendToRing(ring, 'c', A, 100);
      expect(ring).toEqual([
        { data: 'a', geometry: A },
        { data: 'b', geometry: B },
        { data: 'c', geometry: A },
      ]);
    });

    it('starts a new segment after a restored segment with no geometry', () => {
      const ring = appendToRing([{ data: 'v1' }], 'new', A, 100);
      expect(ring).toEqual([{ data: 'v1' }, { data: 'new', geometry: A }]);
    });

    it('trims from the head across segments; a partly trimmed head keeps its geometry', () => {
      let ring: ScrollbackRing = [];
      ring = appendToRing(ring, '0123', A, 10);
      ring = appendToRing(ring, '4567', B, 10);
      ring = appendToRing(ring, '89ABC', A, 10);
      expect(ring).toEqual([
        { data: '3', geometry: A },
        { data: '4567', geometry: B },
        { data: '89ABC', geometry: A },
      ]);
      ring = appendToRing(ring, 'DEFGH', A, 10);
      expect(ring).toEqual([{ data: '89ABCDEFGH', geometry: A }]);
    });

    it('keeps only the trailing cap chars of a single oversized chunk', () => {
      expect(appendToRing([{ data: 'old', geometry: B }], 'abcdefgh', A, 4)).toEqual([
        { data: 'efgh', geometry: A },
      ]);
    });

    it('matches a flat reference across many mixed appends and trims', () => {
      const geoms = [A, B, undefined];
      let seed = 7;
      const rand = (n: number) => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed % n;
      };
      const cap = 9000;
      let fast: ScrollbackRing = [];
      let ref: ScrollbackRing = [];
      for (let i = 0; i < 400; i++) {
        const g = geoms[rand(3)];
        const chunk = String.fromCharCode(97 + (i % 26)).repeat(
          rand(5) === 0 ? rand(7000) : rand(40),
        );
        fast = appendToRing(fast, chunk, g, cap);
        const last = ref[ref.length - 1];
        const next =
          last &&
          (last.geometry === g ||
            (last.geometry && g && last.geometry.cols === g.cols && last.geometry.rows === g.rows))
            ? [...ref.slice(0, -1), { ...last, data: last.data + chunk }]
            : [...ref, g ? { data: chunk, geometry: g } : { data: chunk }];
        let excess = next.reduce((n, x) => n + x.data.length, 0) - cap;
        while (excess > 0) {
          const h = next[0];
          if (h.data.length <= excess) {
            next.shift();
            excess -= h.data.length;
          } else {
            next[0] = { ...h, data: h.data.slice(excess) };
            excess = 0;
          }
        }
        ref = next;
        expect(fast).toEqual(ref);
      }
    });

    it('does not mutate the ring it is given', () => {
      const ring: ScrollbackRing = [{ data: 'x', geometry: A }];
      appendToRing(ring, 'y', A, 100);
      expect(ring).toEqual([{ data: 'x', geometry: A }]);
    });
  });

  describe('coldReplay', () => {
    it('is empty for an empty ring', () => {
      expect(coldReplay([])).toEqual({ data: '', runs: [] });
      expect(coldReplay([{ data: '', geometry: A }])).toEqual({ data: '', runs: [] });
      expect(
        coldReplay([
          { data: '', geometry: A },
          { data: '', geometry: B },
        ]),
      ).toEqual({
        data: '',
        runs: [],
      });
    });

    it('replays a resize that no output followed as an empty run at its size', () => {
      // 44 -> 12 -> 44 rows with nothing printed at 12: the shrink still pushed rows into xterm's
      // scrollback, and the next output is addressed at the cursor row the shrink left.
      const tall = { cols: 100, rows: 44 };
      const short = { cols: 100, rows: 12 };
      let ring: ScrollbackRing = [];
      ring = appendToRing(ring, 'RUN1', tall, 100);
      ring = appendToRing(ring, '', short, 100);
      ring = appendToRing(ring, '', tall, 100);
      ring = appendToRing(ring, 'RUN2', tall, 100);
      const { data, runs, tail } = coldReplay(ring);
      expect(data).toBe(`RUN1RUN2${tail?.data}`);
      expect(runs).toEqual([
        { length: 4, geometry: tall },
        { length: 0, geometry: short },
        { length: 4 + (tail?.data.length ?? 0), geometry: tall },
      ]);
    });

    it('ends on the last size even when no output followed it', () => {
      const ring: ScrollbackRing = [
        { data: 'out', geometry: A },
        { data: '', geometry: B },
      ];
      const { data, runs, tail } = coldReplay(ring);
      expect(tail).toEqual({ data: `${REPLAY_MODE_NEUTRALIZER}\r\n`, geometry: B });
      expect(data).toBe(`out${tail?.data}`);
      expect(runs).toEqual([
        { length: 3, geometry: A },
        { length: tail?.data.length, geometry: B },
      ]);
    });

    it('is exactly the ring plus the tail, each run at its size, the tail in the last', () => {
      const ring: ScrollbackRing = [
        { data: 'old', geometry: A },
        { data: 'v1-ish' },
        { data: 'new', geometry: B },
      ];
      const { data, runs, tail } = coldReplay(ring);
      expect(tail).toEqual({ data: `${REPLAY_MODE_NEUTRALIZER}\r\n`, geometry: B });
      expect(data).toBe(`oldv1-ishnew${tail?.data}`);
      expect(runs).toEqual([
        { length: 3, geometry: A },
        { length: 6 },
        { length: 3 + (tail?.data.length ?? 0), geometry: B },
      ]);
    });
  });

  describe('attachReplay', () => {
    it('is the ring as it is, run by run: no neutralizer, newline or marker', () => {
      const ring: ScrollbackRing = [
        { data: 'old', geometry: A },
        { data: '', geometry: B },
        { data: 'v1-ish' },
        { data: 'live', geometry: B },
      ];
      const { data, runs } = attachReplay(ring);
      expect(data).toBe('oldv1-ishlive');
      expect(runs).toEqual([
        { length: 3, geometry: A },
        { length: 0, geometry: B },
        { length: 6 },
        { length: 4, geometry: B },
      ]);
      expect(data).not.toContain(REPLAY_MODE_NEUTRALIZER);
      expect(data).not.toContain('relaunched');
    });

    it('is empty for an empty ring', () => {
      expect(attachReplay([])).toEqual({ data: '', runs: [] });
    });
  });

  it('round-trips serialize -> restore, segment geometry included', () => {
    const p: PersistedScrollback = {
      version: 2,
      sessionId: 's1',
      segments: [
        { data: 'line1\r\n', geometry: { cols: 144, rows: 73 } },
        { data: '\x1b[2mdim\x1b[0m\r\n' },
        { data: 'line3\r\n', geometry: B },
      ],
    };
    expect(restoreScrollback(serializeScrollback(p))).toEqual({ kind: 'ok', scrollback: p });
  });

  it('round-trips the launch mark, and drops one that does not fit the ring', () => {
    const p: PersistedScrollback = {
      version: 2,
      sessionId: 's1',
      segments: [{ data: 'run1run2', geometry: B }],
      beforeLaunch: 4,
    };
    expect(restoreScrollback(serializeScrollback(p))).toEqual({ kind: 'ok', scrollback: p });
    for (const beforeLaunch of [9, -1, 1.5, '4']) {
      const blob = JSON.stringify({ ...JSON.parse(serializeScrollback(p)), beforeLaunch });
      const r = restoreScrollback(blob);
      expect(r.kind === 'ok' && r.scrollback.beforeLaunch).toBeUndefined();
    }
  });

  it('writes a segment on disk as {cols, rows, data}', () => {
    const blob = serializeScrollback({
      version: 2,
      sessionId: 's1',
      segments: [{ data: 'x', geometry: B }, { data: 'y' }],
    });
    expect(JSON.parse(blob)).toEqual({
      version: 2,
      sessionId: 's1',
      segments: [{ cols: 90, rows: 20, data: 'x' }, { data: 'y' }],
    });
  });

  it('loads a v1 file (written before geometry was recorded) as one segment with no geometry', () => {
    const v1 = JSON.stringify({ version: 1, sessionId: 's1', data: 'old\r\n' });
    expect(restoreScrollback(v1)).toEqual({
      kind: 'ok',
      scrollback: { version: 2, sessionId: 's1', segments: [{ data: 'old\r\n' }] },
    });
  });

  it.each([
    ['missing', {}],
    ['zero cols', { cols: 0, rows: 24 }],
    ['negative rows', { cols: 80, rows: -1 }],
    ['fractional', { cols: 80.5, rows: 24 }],
    ['non-numeric', { cols: '80', rows: 24 }],
    ['absurd', { cols: 100000, rows: 24 }],
  ])('keeps a segment but drops %s geometry', (_label, geometry) => {
    const blob = JSON.stringify({
      version: 2,
      sessionId: 's',
      segments: [{ ...geometry, data: 'x' }],
    });
    expect(restoreScrollback(blob)).toEqual({
      kind: 'ok',
      scrollback: { version: 2, sessionId: 's', segments: [{ data: 'x' }] },
    });
  });

  it('reads missing or garbage input as empty', () => {
    expect(restoreScrollback(undefined)).toEqual({ kind: 'empty' });
    expect(restoreScrollback('not json')).toEqual({ kind: 'empty' });
    expect(restoreScrollback('{"version":2,"sessionId":"s"}')).toEqual({ kind: 'empty' });
    expect(restoreScrollback('{"version":2,"sessionId":"s","segments":[{"cols":80}]}')).toEqual({
      kind: 'empty',
    });
    expect(restoreScrollback('{"version":2,"sessionId":"s","segments":[null]}')).toEqual({
      kind: 'empty',
    });
    expect(restoreScrollback('{"version":2,"segments":[]}')).toEqual({ kind: 'empty' });
    expect(restoreScrollback('{"version":1,"sessionId":"s"}')).toEqual({ kind: 'empty' });
    expect(restoreScrollback('[]')).toEqual({ kind: 'empty' });
  });

  it('explicitly refuses a newer scrollback format', () => {
    expect(restoreScrollback('{"version":3,"sessionId":"s","segments":[]}')).toEqual({
      kind: 'newer',
    });
  });

  describe('scrollbackReplayPadding', () => {
    it('is one screen of newlines, which moves the history into the scrollback', () => {
      expect(scrollbackReplayPadding(24)).toBe('\r\n'.repeat(24));
    });

    it('is empty when the row count is unknown or non-positive', () => {
      expect(scrollbackReplayPadding(0)).toBe('');
      expect(scrollbackReplayPadding(-5)).toBe('');
    });
  });
});

it('keeps the size of the first segment that is left when the ring is cut', () => {
  const geometry = { cols: 100, rows: 30 };
  const ring = [{ data: 'abc', geometry }, { data: 'def' }, { data: 'ghi' }];
  expect(ringFrom(ring, 4)).toEqual([{ data: 'ef', geometry }, { data: 'ghi' }]);
  expect(ringFrom(ring, 0)).toEqual(ring);
  expect(ringFrom(ring, 9)).toEqual([]);
});
