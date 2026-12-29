import { describe, expect, it } from 'vitest';
import { isMarkType, markMessage } from './attention';

const ok = (message: unknown) => markMessage.safeParse(message).success;
const many = <T>(n: number, one: T) => Array.from({ length: n }, () => one);
const upTo = '2026-12-28T10:00:00.000Z';

describe('the calls that mark, dismiss and quiet', () => {
  it('take what they name', () => {
    expect(ok({ type: 'mcp:markAllRead', requestId: 1, upTo })).toBe(true);
    expect(ok({ type: 'attention:seen', episodes: [{ sessionId: 'a', episode: 1 }] })).toBe(true);
    expect(ok({ type: 'mcp:dismissItems', itemIds: ['unsent-notice:a:t'] })).toBe(true);
    for (const until of [1, 'muted', null])
      expect(ok({ type: 'attention:quiet', target: { threadId: 't' }, until })).toBe(true);
  });

  it('refuse a field they do not know and a target that names two things', () => {
    expect(ok({ type: 'mcp:markAllRead', requestId: 1, upTo, all: true })).toBe(false);
    expect(ok({ type: 'mcp:markAllRead', requestId: 1, upTo: 'today' })).toBe(false);
    const target = { sessionId: 'a', threadId: 't' };
    expect(ok({ type: 'attention:quiet', target, until: null })).toBe(false);
    expect(ok({ type: 'attention:quiet', target: {}, until: null })).toBe(false);
  });

  it('limit every list', () => {
    const episode = { sessionId: 'a', episode: 1 };
    expect(ok({ type: 'attention:seen', episodes: many(200, episode) })).toBe(true);
    expect(ok({ type: 'attention:seen', episodes: many(201, episode) })).toBe(false);
    for (const [type, field] of [
      ['mcp:dismissItems', 'itemIds'],
      ['mcp:markRead', 'messageIds'],
    ]) {
      expect(ok({ type, [field]: many(500, 'x') })).toBe(true);
      expect(ok({ type, [field]: many(501, 'x') })).toBe(false);
    }
  });

  it('are told apart from every other message', () => {
    expect(isMarkType('mcp:markAllRead')).toBe(true);
    expect(isMarkType('mcp:compose')).toBe(false);
  });
});
