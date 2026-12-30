import { describe, expect, it } from 'vitest';
import { parseSearch, removeSign, typeInto } from './search-signs';

const parsed = (query: string) => {
  const { local, kind, term } = parseSearch(query);
  return [local, kind, term];
};

describe('signs', () => {
  it.each([
    ['checkout', [false, '', 'checkout']],
    ['@payment', [false, '@', 'payment']],
    ['/app.tsx', [false, '/', 'app.tsx']],
    ['#retryLimit', [false, '#', 'retryLimit']],
    ['$ECONNREFUSED', [false, '$', 'ECONNREFUSED']],
    ['>word wrap', [false, '>', 'word wrap']],
    ['~', [true, '', '']],
    ['~/app.tsx', [true, '/', 'app.tsx']],
    ['~error', [true, '', 'error']],
  ])('reads %s', (query, expected) => {
    expect(parsed(query)).toEqual(expected);
  });

  it('counts a sign only as the first character, ~ first and then one other', () => {
    expect(parsed('a@b')).toEqual([false, '', 'a@b']);
    expect(parsed('@~x')).toEqual([false, '@', '~x']);
    expect(parsed('#$x')).toEqual([false, '#', '$x']);
    expect(parsed('~~x')).toEqual([true, '', '~x']);
  });

  it('searches for a sign itself after a backslash, and keeps the field as typed', () => {
    expect(parseSearch('\\$HOME')).toMatchObject({ kind: '', term: '$HOME', typed: '\\$HOME' });
    expect(parseSearch('~\\#1')).toMatchObject({ local: true, kind: '', term: '#1' });
    expect(parsed('\\d+')).toEqual([false, '', '\\d+']);
  });

  it('turns what is typed into signs behind those already there', () => {
    expect(typeInto('', '@')).toBe('@');
    expect(typeInto('~', '/')).toBe('~/');
    expect(typeInto('#', 'a')).toBe('#a');
    expect(typeInto('#a', '@a')).toBe('#@a');
    expect(typeInto('~', '~')).toBe('~~');
    expect(typeInto('@pay', '')).toBe('@');
  });

  it('takes the last sign away', () => {
    expect(removeSign('~/')).toBe('~');
    expect(removeSign('~')).toBe('');
    expect(removeSign('#')).toBe('');
  });
});
