import { describe, expect, it } from 'vitest';
import { coerceThemeOptions, themeById, themeOptionValues, themePicks } from './registry';

const night = themeById('liquid-night');
const values = (liquid: Record<string, string>) => themeOptionValues(night, { liquid });

describe('the background and its colour', () => {
  it('are Liquid Night in magenta until something is picked', () => {
    expect(themeOptionValues(night, {})).toEqual({ background: 'liquid-night', colour: 'magenta' });
  });

  it('a colour stored before there were backgrounds is still Liquid Night in that colour', () => {
    expect(coerceThemeOptions({ liquid: { colour: 'ember' } })).toEqual({
      liquid: { colour: 'ember' },
    });
    expect(values({ colour: 'ember' })).toEqual({ background: 'liquid-night', colour: 'ember' });
  });

  it('each background remembers its own colour', () => {
    const stored = { colour: 'lagoon', 'colour-mist': 'pine' };
    expect(values({ ...stored, background: 'mist' }).colour).toBe('pine');
    expect(values({ ...stored, background: 'dunes' }).colour).toBe('rust');
    expect(values(stored).colour).toBe('lagoon');
  });

  it('two backgrounds with a colour of the same name do not share the pick', () => {
    expect(values({ background: 'star-trails', colour: 'ember' }).colour).toBe('indigo');
    expect(values({ background: 'star-trails', 'colour-star-trails': 'ember' }).colour).toBe(
      'ember',
    );
  });

  it('offers only the colours of the chosen background, under the key they are kept', () => {
    const [background, colour, ...rest] = themePicks(night, { liquid: { background: 'dunes' } });
    expect(background).toMatchObject({ key: 'background', value: 'dunes' });
    expect(colour).toMatchObject({ key: 'colour-dunes', value: 'rust' });
    expect(colour.option.choices.map((c) => c.id)).toEqual(['rust', 'moon', 'rose']);
    expect(rest).toEqual([]);
  });
});

describe('stored values another version wrote', () => {
  it('an unknown background falls back and keeps every colour', () => {
    const kept = { colour: 'violet', 'colour-paper': 'moss' };
    const read = coerceThemeOptions({ liquid: { background: 'aurora', ...kept } });
    expect(read).toEqual({ liquid: kept });
    expect(themeOptionValues(night, read)).toEqual({
      background: 'liquid-night',
      colour: 'violet',
    });
  });

  it('an unknown colour falls back and keeps the background', () => {
    const read = coerceThemeOptions({ liquid: { background: 'paper', 'colour-paper': 'neon' } });
    expect(read).toEqual({ liquid: { background: 'paper' } });
    expect(themeOptionValues(night, read)).toEqual({ background: 'paper', colour: 'coral' });
  });

  it.each([null, 'mist', 7, [], { liquid: 'mist' }, { liquid: { background: 3, colour: {} } }])(
    'reads %j as nothing picked',
    (stored) => expect(coerceThemeOptions(stored)).toEqual({}),
  );

  it('unknown values that reach the page without being read first still give a look', () => {
    expect(values({ background: 'aurora', colour: 'neon' })).toEqual({
      background: 'liquid-night',
      colour: 'magenta',
    });
  });
});
