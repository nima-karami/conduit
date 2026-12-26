import { describe, expect, it } from 'vitest';
import { HOME, WINDOWS_PLACE } from './folder-calls.fake';
import { crumbsOf, folderName } from './folder-crumbs';

const posix = { home: HOME, roots: ['/'] };
const mac = { home: '/Users/Fran', roots: ['/'] };
const windows = { home: WINDOWS_PLACE.home, roots: WINDOWS_PLACE.roots };

describe('crumbsOf', () => {
  it.each([
    ['/home/alex', posix, [['Home', '/home/alex']]],
    [
      '/home/alex/work',
      posix,
      [
        ['Home', '/home/alex'],
        ['work', '/home/alex/work'],
      ],
    ],
    ['/', posix, [['This machine', '/']]],
    [
      '/srv/my site',
      posix,
      [
        ['This machine', '/'],
        ['srv', '/srv'],
        ['my site', '/srv/my site'],
      ],
    ],
    [
      '/home/alexa',
      posix,
      [
        ['This machine', '/'],
        ['home', '/home'],
        ['alexa', '/home/alexa'],
      ],
    ],
    [
      '/srv/a\\b',
      posix,
      [
        ['This machine', '/'],
        ['srv', '/srv'],
        ['a\\b', '/srv/a\\b'],
      ],
    ],
    [
      '/home/alex/日本語',
      posix,
      [
        ['Home', '/home/alex'],
        ['日本語', '/home/alex/日本語'],
      ],
    ],
    [
      'C:\\Users\\alex\\work',
      windows,
      [
        ['Home', 'C:\\Users\\alex'],
        ['work', 'C:\\Users\\alex\\work'],
      ],
    ],
    [
      '/Users/Fran/Notes partagées/東京 team',
      mac,
      [
        ['Home', '/Users/Fran'],
        ['Notes partagées', '/Users/Fran/Notes partagées'],
        ['東京 team', '/Users/Fran/Notes partagées/東京 team'],
      ],
    ],
    [
      'C:\\Users\\alex\\my notes\\東京 team',
      windows,
      [
        ['Home', 'C:\\Users\\alex'],
        ['my notes', 'C:\\Users\\alex\\my notes'],
        ['東京 team', 'C:\\Users\\alex\\my notes\\東京 team'],
      ],
    ],
    ['D:\\', windows, [['D:\\', 'D:\\']]],
    [
      'D:\\repos\\api',
      windows,
      [
        ['D:\\', 'D:\\'],
        ['repos', 'D:\\repos'],
        ['api', 'D:\\repos\\api'],
      ],
    ],
  ])('%s', (path, machine, expected) => {
    expect(crumbsOf({ path, ...machine }).map((one) => [one.label, one.path])).toEqual(expected);
  });
});

it('names a folder by its last part, and a root by itself', () => {
  expect(folderName('/home/alex/my notes')).toBe('my notes');
  expect(folderName('/')).toBe('/');
  expect(folderName('D:\\repos\\api')).toBe('api');
  expect(folderName('D:\\')).toBe('D:\\');
  expect(folderName('~/work')).toBe('work');
});
