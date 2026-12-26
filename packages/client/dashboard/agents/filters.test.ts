import { expect, it } from 'vitest';
import { demoDirectory, SPACES } from '../network.fake';
import { NO_QUERY } from './agent-tree';
import { agentFilter } from './filters';

const labels = (directory: typeof demoDirectory) =>
  agentFilter(directory, SPACES.shop, [], NO_QUERY, () => {}).groups.map(({ options }) =>
    options.map(({ label }) => label),
  );

it('choices keep the directory’s order, whichever agent comes first', () => {
  const expected = [
    ['Alex', 'Sam'],
    ['Laptop', 'Workstation', 'Mac', 'Sam’s laptop'],
    ['Claude Code', 'Codex'],
    ['Working', 'Needs you'],
  ];
  expect(labels(demoDirectory)).toEqual(expected);
  expect(labels({ ...demoDirectory, sessions: demoDirectory.sessions.toReversed() })).toEqual(
    expected,
  );
});
