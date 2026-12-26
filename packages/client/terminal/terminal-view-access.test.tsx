// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { expect, it } from 'vitest';
import { MACHINES, PEOPLE } from '../dashboard/network.fake';
import { peopleDirectory, ROLES } from '../dashboard/people/people.fake';
import { peopleHarness } from '../sharing/testing';
import { terminalControl } from './terminal-control';
import { TerminalViewAccess } from './terminal-view-access';

const page = peopleHarness();
const machine = MACHINES.laptop;
const session = 'checkout';
const sessionId = qualify(machine, session);
const directory = (mayRequestControl: boolean, me = PEOPLE.sam) => ({
  ...peopleDirectory,
  me,
  people: peopleDirectory.people.map((person) =>
    person.id === PEOPLE.sam && !mayRequestControl
      ? { ...person, roles: person.roles.map((role) => ({ ...role, role: ROLES.reviewer })) }
      : person,
  ),
  sessions: peopleDirectory.sessions.map((entry) =>
    entry.machine === machine && entry.session === session
      ? { ...entry, access: 'view' as const }
      : entry,
  ),
});

it('points to View only when a key is refused and offers the session upgrade', async () => {
  const { asked } = await page.show(<TerminalViewAccess sessionId={sessionId} />, {
    directory: directory(true),
  });
  try {
    await act(async () => {
      terminalControl.receive(sessionId, { t: 'control', person: null, you: false });
      expect(terminalControl.mayType(sessionId, 'x')).toBe(false);
    });
    expect(document.querySelector('.terminal-view-access__pulse')).not.toBeNull();
    await page.press('View only');
    await page.press('Ask for Control');
    expect(asked).toContainEqual({
      route: 'POST access-requests',
      params: undefined,
      body: { on: { kind: 'session', machine, session }, level: 'control' },
    });
  } finally {
    await act(async () => terminalControl.receive(sessionId, { t: 'ended', code: 0 }));
  }
});

it('gives a role capped at View the reason and no upgrade action', async () => {
  await page.show(<TerminalViewAccess sessionId={sessionId} />, { directory: directory(false) });
  expect(page.need('View only').title).toContain('Your role');
  await page.press('View only');
  expect(page.get('Ask for Control')).toBeUndefined();
});

it('does not show the sign to the agent’s owner', async () => {
  await page.show(<TerminalViewAccess sessionId={sessionId} />, {
    directory: directory(true, PEOPLE.alex),
  });
  expect(page.get('View only')).toBeUndefined();
});
