import { describe, expect, it } from 'vitest';
import {
  LIBRARY_LIMITS,
  LIBRARY_TOOL_NAMES,
  OP_OF_TOOL,
  parseAssignArgs,
  parseBrowseArgs,
  parseReadArgs,
  parseSearchArgs,
} from '../../src/contracts/library';

const code = (o: { ok: boolean; error?: { code: string } }) => (o.ok ? 'ok' : o.error?.code);

describe('library argument validation', () => {
  it('maps every tool to one op', () => {
    expect(LIBRARY_TOOL_NAMES.map((t) => OP_OF_TOOL[t])).toEqual(['browse', 'search', 'read']);
  });

  it('browse takes no arguments or the three optional ones, nothing else', () => {
    expect(code(parseBrowseArgs(undefined))).toBe('ok');
    expect(code(parseBrowseArgs({ collection: 'Writing', path: 'Writing/notes' }))).toBe('ok');
    expect(code(parseBrowseArgs({ machine: 'x' }))).toBe('invalid_args');
    expect(code(parseBrowseArgs({ collection: '' }))).toBe('invalid_args');
  });

  it('search needs a non-blank query within the cap and a known kind', () => {
    expect(code(parseSearchArgs({ query: 'watchdog', kind: 'skill' }))).toBe('ok');
    expect(code(parseSearchArgs({ query: '   ' }))).toBe('invalid_args');
    expect(code(parseSearchArgs({ query: 'q'.repeat(LIBRARY_LIMITS.queryChars + 1) }))).toBe(
      'invalid_args',
    );
    expect(code(parseSearchArgs({ query: 'x', kind: 'secret' }))).toBe('invalid_args');
  });

  it('read needs a path and bounds offset and limit', () => {
    expect(code(parseReadArgs({ path: 'a/b/c.md', offset: 10, limit: 50 }))).toBe('ok');
    expect(code(parseReadArgs({}))).toBe('invalid_args');
    expect(code(parseReadArgs({ path: 'a', offset: -1 }))).toBe('invalid_args');
    expect(code(parseReadArgs({ path: 'a', limit: LIBRARY_LIMITS.readLines + 1 }))).toBe(
      'invalid_args',
    );
    expect(code(parseReadArgs({ path: 'a', offset: 1.5 }))).toBe('invalid_args');
  });

  it('assign takes a bounded list of names', () => {
    expect(code(parseAssignArgs({ collections: ['Conduit dev'] }))).toBe('ok');
    expect(code(parseAssignArgs({ collections: [''] }))).toBe('invalid_args');
    expect(code(parseAssignArgs({ collections: 'Conduit dev' }))).toBe('invalid_args');
  });
});
