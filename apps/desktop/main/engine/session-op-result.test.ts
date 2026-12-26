import { expect, it } from 'vitest';
import { sessionOpResult } from './session-op-result';

it('passes on what a move changes, so that a move which only changes a rule can be confirmed', () => {
  const refused: Parameters<typeof sessionOpResult>[1] = {
    ok: false,
    reason: 'needs_confirmation',
    gains: [],
    rules: [{ key: 'space:work', tool: 'open_session', effect: 'allow_starts' }],
  };
  expect(sessionOpResult(4, refused)).toEqual({
    type: 'session:opResult',
    requestId: 4,
    ...refused,
  });
  expect(sessionOpResult(5, { ok: true })).toEqual({
    type: 'session:opResult',
    requestId: 5,
    ok: true,
  });
});
