import { expect, it, vi } from 'vitest';
import { renderPool, renderPoolSize } from '../../storybook/checks/render-pool.mjs';

it('replaces a crashed page and preserves job order across workers', async () => {
  let nextPage = 0;
  const close = vi.fn();
  let release: () => void = () => {};
  const crashed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const results = await renderPool(
    ['slow', 'crash', 'after'],
    2,
    async () => {
      const page = ++nextPage;
      return {
        async visit(label: string) {
          if (label === 'slow') await crashed;
          if (label === 'crash') throw new Error('Page crashed');
          return { label, page };
        },
        async close() {
          close(page);
          if (page === 2) release();
        },
      };
    },
    (label, error) => ({ label, error: String(error) }),
  );
  expect(results).toEqual([
    { label: 'slow', page: 1 },
    { label: 'crash', error: 'Error: Page crashed' },
    { label: 'after', page: 3 },
  ]);
  expect(close.mock.calls.map(([page]) => page).sort()).toEqual([1, 2, 3]);
});

it('uses four pages on a four-CPU runner and caps concurrency by job count', () => {
  expect(renderPoolSize(750, 4)).toBe(4);
  expect(renderPoolSize(2, 16)).toBe(2);
});
