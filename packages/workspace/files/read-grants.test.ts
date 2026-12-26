import { describe, expect, it } from 'vitest';
import { createGrantStore } from './read-grants';

// A deterministic canonicalizer for tests: lower-case + strip a trailing slash, so
// we can exercise the "two spellings of the same file collapse to one grant" path
// without touching the real filesystem.
const lc = async (p: string) => p.toLowerCase().replace(/\/+$/, '');

describe('createGrantStore — add / has', () => {
  it('grants a file it was told to add', async () => {
    const g = createGrantStore({ canonical: lc });
    await g.add('/work/a.ts');
    expect(await g.has('/work/a.ts')).toBe(true);
  });

  it('does not grant a path that was never added', async () => {
    const g = createGrantStore({ canonical: lc });
    await g.add('/work/a.ts');
    expect(await g.has('/work/b.ts')).toBe(false);
  });

  it('canonicalizes on BOTH add and has, so two spellings of one file collide', async () => {
    const g = createGrantStore({ canonical: lc });
    await g.add('/Work/A.TS');
    // Different surface spelling, same canonical path -> granted.
    expect(await g.has('/work/a.ts')).toBe(true);
  });

  it('reports its size (distinct canonical entries only)', async () => {
    const g = createGrantStore({ canonical: lc });
    await g.add('/work/a.ts');
    await g.add('/WORK/A.TS'); // same canonical -> not a new entry
    await g.add('/work/b.ts');
    expect(g.size).toBe(2);
  });
});

describe('createGrantStore — bounded cap + eviction', () => {
  it('evicts the OLDEST grant when the cap is exceeded (fail-closed)', async () => {
    const g = createGrantStore({ canonical: lc, cap: 2 });
    await g.add('/a');
    await g.add('/b');
    await g.add('/c'); // exceeds cap of 2 -> oldest (/a) evicted
    expect(await g.has('/a')).toBe(false);
    expect(await g.has('/b')).toBe(true);
    expect(await g.has('/c')).toBe(true);
    expect(g.size).toBe(2);
  });

  it('re-adding an existing grant refreshes its recency (LRU-lite)', async () => {
    const g = createGrantStore({ canonical: lc, cap: 2 });
    await g.add('/a');
    await g.add('/b');
    await g.add('/a'); // touch /a -> now /b is the oldest
    await g.add('/c'); // evicts the oldest, which is now /b
    expect(await g.has('/a')).toBe(true);
    expect(await g.has('/b')).toBe(false);
    expect(await g.has('/c')).toBe(true);
  });

  it('never grows beyond the cap under churn', async () => {
    const g = createGrantStore({ canonical: lc, cap: 3 });
    for (let i = 0; i < 50; i++) await g.add(`/f${i}`);
    expect(g.size).toBe(3);
    // Only the last 3 added survive.
    expect(await g.has('/f49')).toBe(true);
    expect(await g.has('/f48')).toBe(true);
    expect(await g.has('/f47')).toBe(true);
    expect(await g.has('/f46')).toBe(false);
  });

  it('defaults to a sane cap when none is supplied', async () => {
    const g = createGrantStore({ canonical: lc });
    for (let i = 0; i < 600; i++) await g.add(`/f${i}`);
    // Default cap is 500; oldest 100 evicted.
    expect(g.size).toBe(500);
    expect(await g.has('/f599')).toBe(true);
    expect(await g.has('/f99')).toBe(false);
  });
});
