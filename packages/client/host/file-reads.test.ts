import type { WebviewToHost } from '@conduit/workspace/protocol';
import { expect, it } from 'vitest';
import { asRead, isNewestRead, savedFile } from './file-reads';

const path = '/a.md';
const read = () => asRead({ type: 'readFile', path } as WebviewToHost) as { asked?: number };
const answer = (asked?: number) => ({
  type: 'fileContent' as const,
  doc: { path, language: 'markdown', content: '', truncated: false, binary: false },
  asked,
});

it('drops a content that was asked for before the file was saved', () => {
  const before = read();
  savedFile(path);
  expect(isNewestRead(answer(before.asked))).toBe(false);
  expect(isNewestRead(answer(read().asked))).toBe(true);
});
it('drops a content that was asked for before the one on screen', () => {
  const older = read();
  const newer = read();
  expect(isNewestRead(answer(newer.asked))).toBe(true);
  expect(isNewestRead(answer(older.asked))).toBe(false);
});
it('takes the answer of a machine that does not say which read it answers', () => {
  savedFile(path);
  expect(isNewestRead(answer())).toBe(true);
});
it('drops the authors of lines that were asked for before the ones on screen', () => {
  const blame = () => asRead({ type: 'git:blame', sessionId: 's', path }) as { asked?: number };
  const lines = ({ asked }: { asked?: number }) =>
    isNewestRead({ type: 'git:blameResult', sessionId: 's', path, lines: [], asked });
  const older = blame();
  const newer = blame();
  expect(lines(newer)).toBe(true);
  expect(lines(older)).toBe(false);
});
it('leaves a check on the side as it is', () => {
  const check = { type: 'readFile' as const, path, requestId: 1 };
  expect(asRead(check)).toBe(check);
});
