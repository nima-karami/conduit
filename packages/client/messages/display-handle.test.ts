import { expect, it } from 'vitest';
import { remoteHandle, remoteMachine } from '../../../test/helpers/displayed-handles';
import { displayHandle } from './display-handle';

it('shows a remote handle with the named machine or a neutral fallback', () => {
  expect(displayHandle(remoteHandle)).toBe('reader-7 · another machine');
  expect(
    displayHandle(remoteHandle, {
      sessions: [],
      machines: [{ id: remoteMachine, owner: 'owner', name: 'Tower', access: 'locked' }],
    }),
  ).toBe('reader-7 · Tower');
  expect(displayHandle(remoteHandle, null, remoteMachine)).toBe('reader-7');
  expect(displayHandle('conduit')).toBe('conduit');
  expect(displayHandle('you')).toBe('you');
});

it('names an agent that is known only by its session id by its title', () => {
  const directory = {
    machines: [{ id: remoteMachine, owner: 'owner', name: 'Tower', access: 'locked' as const }],
    sessions: [{ machine: remoteMachine, session: 'e66haio2gm', title: 'Release notes' }],
  };
  expect(displayHandle(`e66haio2gm@${remoteMachine}`, directory as never)).toBe(
    'Release notes · Tower',
  );
});
