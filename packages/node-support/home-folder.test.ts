import { expect, it } from 'vitest';
import { homeMask } from './home-folder';

it.each([
  ['/home/ann', '~'],
  ['/home/ann/', '~/'],
  ['cwd=/home/ann/work', 'cwd=~/work'],
  ['no such file: "/home/ann/a b.ts"', 'no such file: "~/a b.ts"'],
  ['file:///home/ann/a.ts', 'file:~/a.ts'],
  ['/home/ann:/home/ann/bin.', '~:~/bin.'],
  ['it is in /home/ann.', 'it is in ~.'],
  // Someone else's, or another place.
  ['/home/anna/x', '/home/anna/x'],
  ['/home/ann.old/x', '/home/ann.old/x'],
  ['/home/ann-2/x', '/home/ann-2/x'],
  ['/mnt/home/ann/x', '/mnt/home/ann/x'],
  ['/HOME/ann/x', '/HOME/ann/x'],
])('on Linux writes %s as %s', (text, shown) => {
  expect(homeMask(['/home/ann'], 'linux')(text)).toBe(shown);
});

it.each([
  ['C:\\Users\\Ann Lee\\work', '~\\work'],
  ['c:/users/ann lee/work', '~/work'],
  ['{"cwd":"C:\\\\Users\\\\Ann Lee\\\\work"}', '{"cwd":"~\\\\work"}'],
  ['file:///C:/Users/Ann%20Lee/a.ts', 'file:///~/a.ts'],
  ['\\\\?\\C:\\Users\\Ann Lee\\a', '\\\\?\\~\\a'],
  ['C:\\Users\\Ann Leeson\\work', 'C:\\Users\\Ann Leeson\\work'],
  ['D:\\Users\\Ann Lee\\work', 'D:\\Users\\Ann Lee\\work'],
])('on Windows writes %s as %s', (text, shown) => {
  expect(homeMask(['C:\\Users\\Ann Lee'], 'win32')(text)).toBe(shown);
});

it('takes a Mac path in any case, names with signs, and a home behind a link', () => {
  const mask = homeMask(['/Users/ann+(x)', '/var/home/zoë'], 'darwin');
  expect(mask('/users/ANN+(X)/a and /var/home/zoë/b')).toBe('~/a and ~/b');
  expect(mask('/var/home/zoëy/b')).toBe('/var/home/zoëy/b');
});

it('hides nothing for a home that is a whole drive, or none', () => {
  for (const home of ['/', '']) expect(homeMask([home], 'linux')('/a/b')).toBe('/a/b');
  for (const home of ['C:\\', 'C:']) expect(homeMask([home], 'win32')('C:\\a')).toBe('C:\\a');
});
