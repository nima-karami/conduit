// One module decides how much moves (packages/client/motion/allowed.ts); the styles follow it.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');
const SHIPPED = ['apps', 'packages', 'tools/storybook/lib'];
/** The one module that asks the system; allowed.ts decides with it, start.js before the app is there. */
const OWNER = 'packages/client/motion/system.ts';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist', 'out'].includes(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

const files = SHIPPED.flatMap((dir) => sources(join(ROOT, dir))).map((path) => ({
  name: relative(ROOT, path).replaceAll('\\', '/'),
  text: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' '),
}));

const names = (pattern: RegExp) =>
  files.filter(({ name, text }) => name !== OWNER && pattern.test(text)).map(({ name }) => name);

const TIME = /(?<![\w.#-])\d*\.?\d+m?s(?![\w-])/g;
const DECLARATION = /(?<![\w-])(?:transition|animation)(?:-duration|-delay)?\s*:[^;{}]*/g;
/** Delays before something appears: nothing moves while they run. */
const WAITS = [
  ['var(--motion)) 0.12s backwards', 'var(--motion)) backwards'],
  ['ease 0.6s forwards', 'ease forwards'],
] as const;

/** The times in a declaration that `--motion` does not multiply. */
function unscaled(declaration: string): string[] {
  const rest = WAITS.reduce(
    (text, [wait, without]) => text.replace(wait, without),
    declaration,
  ).replace(/calc\(\d*\.?\d+m?s \* var\(--motion\)\)/g, '');
  return (rest.match(TIME) ?? []).filter((time) => Number.parseFloat(time) !== 0);
}

describe('the motion level', () => {
  it('is decided by one module', () => {
    expect(names(/prefers-reduced-motion|data-reduce-motion|dataset\.reduceMotion/)).toEqual([]);
  });

  it('reaches every transition and animation through --motion', () => {
    const bypassing = files
      .filter(({ name }) => name.endsWith('.css'))
      .flatMap(({ name, text }) =>
        (text.match(DECLARATION) ?? [])
          .filter((declaration) => unscaled(declaration).length > 0)
          .map((declaration) => `${name}: ${declaration.replace(/\s+/g, ' ')}`),
      );
    expect(bypassing).toEqual([]);
  });

  it('decides every smooth scroll', () => {
    expect(names(/behavior:\s*'smooth'|scroll-behavior:\s*smooth/)).toEqual([]);
  });

  it('catches a time written past it', () => {
    expect(unscaled('transition: opacity 0.12s ease')).toEqual(['0.12s']);
    expect(unscaled('transition: opacity calc(0.12s * var(--motion)) ease 80ms')).toEqual(['80ms']);
  });
});
