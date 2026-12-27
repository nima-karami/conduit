import { describe, expect, it } from 'vitest';
import {
  cleanStatusText,
  STATUS_MESSAGE_LIMIT,
  STATUS_TITLE_LIMIT,
  withoutMovingSign,
} from './agent-status-text';

describe('withoutMovingSign', () => {
  it.each([
    ['✳ Claude Code', 'Claude Code'],
    ['◐ Claude Code', 'Claude Code'],
    ['◑ Claude Code', 'Claude Code'],
    ['⠋ project', 'project'],
    ['⠙ project', 'project'],
    ['⠙', ''],
    ['project ⠙', 'project ⠙'],
    ['★ Main', '★ Main'],
    ['⠓⠑⠇⠇⠕ ⠺⠕⠗⠇⠙', '⠓⠑⠇⠇⠕ ⠺⠕⠗⠇⠙'],
    ['Fix the login', 'Fix the login'],
    [undefined, undefined],
  ])('%s is %s', (title, shown) => expect(withoutMovingSign(title)).toBe(shown));
});

describe('cleanStatusText', () => {
  it.each([null, true, 1, {}, '', '  ', '\u200b', 'a\nb', '\u001f', '\u007f', '\u0085', '\u009f'])(
    'drops absent, empty and control-containing values (%j)',
    (value) => expect(cleanStatusText(value, STATUS_MESSAGE_LIMIT)).toBeUndefined(),
  );

  it('drops formatting and invisible characters and folds whitespace', () => {
    const invisible =
      '\u00ad\u061c\u180e\u200b\u200f\u202a\u202e\u2060\u2069\ufe00\ufe0f\ufeff\u{e0001}\u{e007f}';
    expect(
      cleanStatusText(`  <b>Conduit</b>${invisible}\u00a0  مرحبا  `, STATUS_MESSAGE_LIMIT),
    ).toBe('<b>Conduit</b> مرحبا');
  });

  it.each([STATUS_TITLE_LIMIT, STATUS_MESSAGE_LIMIT])(
    'caps to %d code points including ellipsis',
    (limit) => {
      const points = '😀'.repeat(limit);
      expect(cleanStatusText(points, limit)).toBe(points);
      expect(cleanStatusText(`${points}😀`, limit)).toBe(`${'😀'.repeat(limit - 1)}…`);
    },
  );
});
