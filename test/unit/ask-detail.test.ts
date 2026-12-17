import { describe, expect, it } from 'vitest';
import { ASK_DETAIL_MAX_BYTES, askDetail } from '../../src/conduit-mcp/ask-detail';

const target = { sessionId: 's1', path: '/repo/file.txt', folder: '/repo', projectId: 'p1' };

describe('permission detail', () => {
  it('shows the target and every argument in a fixed order', () => {
    const args = { z: { d: 1, a: false }, path: '/repo/file.txt', a: ['all', null] };
    const result = askDetail('open_file', args, [target], () => 'Editor');
    expect(result).toBe(
      'Tool: open_file\nSession: "Editor"\nPath: "/repo/file.txt"\na: ["all",null]\npath: "/repo/file.txt"\nz: {"a":false,"d":1}',
    );
    expect(
      askDetail('open_file', { a: args.a, path: args.path, z: args.z }, [target], () => 'Editor'),
    ).toBe(result);
  });

  it('makes Enter, escape, controls and invisible formatting visible', () => {
    const result = askDetail(
      'send_input',
      { text: 'one\n\u001b[0m\u202e\u200btwo\\u001b', keys: ['enter', 'esc'], submit: true },
      [{ ...target, path: null }],
      () => 'Target\nname',
    );
    expect(result?.split('\n')).toEqual([
      'Tool: send_input',
      'Session: "Target\\u000aname"',
      'keys: ["enter","esc"]',
      'submit: true',
      'text: "one\\u000a\\u001b[0m\\u202e\\u200btwo\\\\u001b"',
    ]);
  });

  it('returns nothing when one byte would be lost', () => {
    const base = askDetail('send_input', { text: '' }, [], () => null) ?? '';
    const fill = ASK_DETAIL_MAX_BYTES - Buffer.byteLength(base);
    const text = `é${'a'.repeat(fill - 2)}`;
    const result = askDetail('send_input', { text }, [], () => null);
    expect(Buffer.byteLength(result ?? '')).toBe(ASK_DETAIL_MAX_BYTES);
    expect(askDetail('send_input', { text: `${text}a` }, [], () => null)).toBeNull();
  });
});
