import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { themeById, themeOptionValues } from '../../../workspace/themes/registry';
import { stillName } from '../scene';
import { BACKGROUNDS } from './backgrounds';

const night = themeById('liquid-night');
const offered = night.options.find((option) => option.id === 'background')?.choices ?? [];
const coloursOf = (id: string) => {
  const key = Object.keys(themeOptionValues(night, { liquid: { background: id } }));
  expect(key).toEqual(['background', 'colour']);
  return offered.find((choice) => choice.id === id)?.options?.[0].choices.map((c) => c.id) ?? [];
};
const looks = offered.flatMap(({ id }) =>
  coloursOf(id).map((colour) => ({ background: id, colour })),
);
const css = readFileSync(join(__dirname, 'backgrounds.css'), 'utf8');

it('every background on offer has a scene, and every scene is on offer', () => {
  expect(Object.keys(BACKGROUNDS)).toEqual(offered.map(({ id }) => id));
});

describe.each(offered.map(({ id }) => id))('%s', (id) => {
  const { dyes, clocks, shader, glow, pace, still } = BACKGROUNDS[id];

  it('is complete', () => {
    expect(Object.keys(dyes)).toEqual(coloursOf(id));
    for (const hues of Object.values(dyes)) {
      expect(hues).toHaveLength(5);
      for (const hue of hues) expect(hue).toMatch(/^[0-9a-f]{6}$/);
    }
    for (const value of [glow, pace, still]) expect(value).toBeGreaterThan(0);
    expect(shader).toContain('vec3 scene(vec2 p,vec2 S)');
  });

  it('takes its time only from its clocks', () => {
    expect(shader).not.toMatch(/\bT\b/);
    const used = [...shader.matchAll(/P\[(\d+)(\+i)?\]/g)].map((m) => Number(m[1]));
    expect(Math.max(...used)).toBeLessThan(clocks.length);
    expect(used.length).toBeGreaterThan(0);
  });

  it('uses no floating-point sine hash for scene geometry', () => {
    expect(shader).not.toMatch(/\bhash\s*\(/);
  });

  it('orders constant smoothstep edges from low to high', () => {
    const number = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
    const edges = new RegExp(`\\bsmoothstep\\(\\s*(${number})\\s*,\\s*(${number})\\s*,`, 'g');
    for (const [call, low, high] of shader.matchAll(edges)) {
      expect(Number(low), call).toBeLessThan(Number(high));
    }
  });
});

describe('the still pictures', () => {
  it('there is one for every look, and no other', () => {
    const files = readdirSync(join(__dirname, 'stills')).sort();
    expect(files).toEqual(looks.map((look) => `${stillName(look)}.avif`).sort());
  });

  it.each(looks.map((look) => [stillName(look), look.background] as const))(
    '%s is small, and both the picker and a page that cannot draw find it',
    (name, background) => {
      const file = join(__dirname, 'stills', `${name}.avif`);
      expect(existsSync(file) && statSync(file).size).toBeLessThan(40_000);
      expect(css).toContain(
        `.themepic[data-still="${name}"] {\n  background-image: url("./stills/${name}.avif")`,
      );
      // The default's ground without a GPU is the one theme.css draws.
      expect(css.includes(`[data-scene="off"][data-still="${name}"],`)).toBe(
        background !== 'liquid-night',
      );
    },
  );
});
