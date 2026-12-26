import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it } from 'vitest';
import { qualifyMessage, routeMessage } from './router';
import { unobtrusive } from './unobtrusive';

const M = '7f0c2b1a-4d3e-4c5b-9a8f-000000000001';
const AT = qualify(M, '');
const source = { kind: 'working', scope: 'all', repoRoot: '/repo' } as const;
const ui = (action: Extract<Parameters<typeof unobtrusive>[0], { type: 'mcp:ui' }>['action']) =>
  ({ type: 'mcp:ui', requestId: 'r', sessionId: 's', action }) as const;

it('never switches the agent shown, nor focuses what another person’s machine opens', () => {
  expect(unobtrusive({ type: 'activateSession', sessionId: 's' })).toBeNull();
  expect(
    unobtrusive({
      type: 'openFileInEditor',
      sessionId: 's',
      path: '/a',
      source: 'mcp',
      focus: true,
    }),
  ).toMatchObject({ focus: false });
  expect(unobtrusive(ui({ kind: 'openUrl', url: 'http://x', focus: true }))).toMatchObject({
    action: { focus: false },
  });
  expect(unobtrusive(ui({ kind: 'openReview', source }))).toMatchObject({
    action: { focus: false },
  });
  expect(
    unobtrusive(ui({ kind: 'openGitHistory', repoRoot: '/repo', commit: null })),
  ).toMatchObject({ action: { focus: false } });
});

it('names everything such a message names on the machine whose channel brought it', () => {
  expect(qualifyMessage(M, ui({ kind: 'closeFiles', paths: ['/a'] }))).toMatchObject({
    requestId: `${AT}r`,
    sessionId: `${AT}s`,
    action: { paths: [`${AT}/a`] },
  });
  expect(qualifyMessage(M, ui({ kind: 'closeFiles', paths: 'all' }))).toMatchObject({
    action: { paths: 'all' },
  });
  expect(qualifyMessage(M, ui({ kind: 'openReview', source }))).toMatchObject({
    action: { source: { repoRoot: `${AT}/repo` } },
  });
});

it('sends an answer back to the machine that asked, with its own names', () => {
  const asked = qualifyMessage(M, ui({ kind: 'closeFiles', paths: ['/a'] }));
  if (asked.type !== 'mcp:ui' || asked.action.kind !== 'closeFiles') throw Error('Wrong message');
  const result = {
    kind: 'closeFiles',
    closed: asked.action.paths,
    skipped: [],
  };
  expect(routeMessage({ type: 'mcp:uiResult', requestId: asked.requestId, result })).toEqual({
    machine: M,
    message: {
      type: 'mcp:uiResult',
      requestId: 'r',
      result: { kind: 'closeFiles', closed: ['/a'], skipped: [] },
    },
  });
});
