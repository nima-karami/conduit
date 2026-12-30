import { WORKBENCH_REPLIES } from '@conduit/workspace/contracts/workbench-replies';
import { expect, it } from 'vitest';
import { refusalFor } from './refusals';

it.each([
  ['session:restart', 'agentScope:result'],
  ['session:addDirsToAgent', 'agentScope:result'],
  ['session:relaunchBatch', 'session:relaunchBatchResult'],
  ['session:reparent', 'session:opResult'],
  ['folder:probe', 'folder:probeResult'],
  ['mcp:policyRetry', 'mcp:policyEditResult'],
  ['git:headBlob', 'git:headBlobResult'],
])('settles a refused %s with %s and its original id', (type, reply) => {
  expect(refusalFor({ type, requestId: 21, sessionId: 'session', path: '/chosen' })).toMatchObject({
    type: reply,
    requestId: 21,
  });
});

it('constructs an id-matched result for every engine request in the protocol', () => {
  for (const [type, names] of Object.entries(WORKBENCH_REPLIES)) {
    const id = [
      'mcp:requestAnswer',
      'mcp:personMessage',
      'mcp:permissionAnswer',
      'html:canPreview',
    ].includes(type)
      ? 'refused'
      : 19;
    const message = refusalFor({ type, requestId: id });
    expect(message, `Refusal for ${type}`).toMatchObject({
      type: typeof names === 'string' ? names : names[1],
      requestId: id,
    });
  }
});

it('tells a refused Mark all read that nothing was marked', () => {
  expect(refusalFor({ type: 'mcp:markAllRead', requestId: 4 })).toEqual({
    type: 'mcp:markAllReadResult',
    requestId: 4,
    ok: false,
    ids: [],
  });
});
