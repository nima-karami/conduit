import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { checkSceneStills } from './scene-shaders.mjs';

const looks = [
  { background: 'star-trails', colour: 'indigo' },
  { background: 'paper', colour: 'blue' },
];

it.each([false, true])('writes diagnostics only for failed comparisons (%s)', async (failed) => {
  const temp = mkdtempSync(join(tmpdir(), 'conduit-scene-diagnostics-'));
  const output = join(temp, 'failures');
  const png = Buffer.from('test picture').toString('base64');
  const evaluate = vi.fn();
  for (const { background, colour } of looks) {
    evaluate.mockResolvedValueOnce({
      name: `${background}-${colour}`,
      renderer: 'SwiftShader',
      png,
      width: 1,
      height: 1,
    });
    evaluate.mockResolvedValueOnce(
      failed
        ? { mean: 4, fraction: 0.02, diagnostics: { drawn: png, saved: png, difference: png } }
        : { mean: 1, fraction: 0 },
    );
  }
  try {
    const failures = await checkSceneStills({ evaluate }, looks, output);
    expect(evaluate).toHaveBeenCalledTimes(4);
    const names = looks.map(({ background, colour }) => `${background}-${colour}`);
    if (failed) {
      expect(failures).toEqual(
        names.map((name) => `${name} differs from its still frame (mean 4.00, 2.00% outliers)`),
      );
      expect(readdirSync(output).sort()).toEqual(
        names
          .flatMap((name) => ['drawn', 'saved', 'difference'].map((kind) => `${name}-${kind}.png`))
          .sort(),
      );
    } else {
      expect(failures).toEqual([]);
      expect(existsSync(output)).toBe(false);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
