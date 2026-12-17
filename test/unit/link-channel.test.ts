import { expect, it } from 'vitest';
import type { LinkFrame } from '../../src/contracts/link-protocol';
import { admits, frameLane, sendChannel } from '../../src/network/link-channel';

const control = [
  'call',
  'drive.input',
  'drive.resize',
  'drive.size',
  'drive.open',
  'drive.close',
  'drive.stage',
  'drive.discard',
  'fs.req',
  'fs.write',
  'fs.watch',
  'fs.unwatch',
  'git.req',
  'request.answer',
  'policy.push',
  'policy.revoke',
  'library.result',
] satisfies LinkFrame['t'][];

const served = [
  'call.result',
  'drive.result',
  'drive.staged',
  'fs.res',
  'fs.changed',
  'git.res',
  'request.mirror',
  'request.answered',
  'policy.changed',
  'policy.pushed',
  'library.call',
  'snapshot',
] satisfies LinkFrame['t'][];

it('every control frame is admitted only from a connection the peer opened', () => {
  for (const frame of control) {
    expect(admits(frameLane(frame), 'accepted'), frame).toBe(true);
    expect(admits(frameLane(frame), 'dialed'), frame).toBe(false);
  }
});

it('a served frame is admitted only from a connection I opened', () => {
  for (const frame of served) {
    expect(admits(frameLane(frame), 'dialed'), frame).toBe(true);
    expect(admits(frameLane(frame), 'accepted'), frame).toBe(false);
  }
});

it('sendChannel gives null when the lane’s own connection is down, even if the other is up', () => {
  expect(sendChannel('control', { dialed: false, accepted: true })).toBeNull();
  expect(sendChannel('served', { dialed: true, accepted: false })).toBeNull();
  expect(sendChannel('control', { dialed: true, accepted: true })).toBe('dialed');
  expect(sendChannel('served', { dialed: true, accepted: true })).toBe('accepted');
  expect(sendChannel('either', { dialed: true, accepted: true })).toBe('dialed');
  expect(sendChannel('either', { dialed: false, accepted: true })).toBe('accepted');
  expect(sendChannel('either', { dialed: false, accepted: false })).toBeNull();
});

it('routes view controls and terminal size claims from the controller and output back to it', () => {
  for (const type of ['view.open', 'view.close', 'drive.size'] as const) {
    expect(frameLane(type), type).toBe('control');
  }
  for (const type of ['view.opened', 'view.data', 'view.size', 'view.owner', 'view.end'] as const) {
    expect(frameLane(type), type).toBe('served');
  }
});

it('admits space sync on both linked channels', () => {
  expect(frameLane('space.sync')).toBe('either');
  expect(admits(frameLane('space.sync'), 'dialed')).toBe(true);
  expect(admits(frameLane('space.sync'), 'accepted')).toBe(true);
});

it('accepts configuration requests only from the controller and results only from the server', () => {
  expect(frameLane('config.req')).toBe('control');
  expect(admits(frameLane('config.req'), 'accepted')).toBe(true);
  expect(admits(frameLane('config.req'), 'dialed')).toBe(false);
  for (const type of ['config.res', 'config.changed'] as const) {
    expect(frameLane(type)).toBe('served');
    expect(admits(frameLane(type), 'accepted')).toBe(false);
    expect(admits(frameLane(type), 'dialed')).toBe(true);
  }
});

it('sends agent requests on the control lane and responses on the served lane', () => {
  expect(frameLane('agent.req')).toBe('control');
  expect(frameLane('agent.res')).toBe('served');
});
