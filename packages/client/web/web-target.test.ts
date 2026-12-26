import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it } from 'vitest';
import { demoDirectory, MACHINES, withOffline } from '../dashboard/network.fake';
import { type WebAgent, webAgent, webTarget } from './web-target';

const agent = (level: WebAgent['level'], online = true): WebAgent => ({
  machine: MACHINES.workstation,
  session: 'deploy',
  name: 'Workstation',
  level,
  online,
});
const local = (url: string) => ({
  kind: 'localhost',
  machine: MACHINES.workstation,
  session: 'deploy',
  url,
});

describe('webTarget', () => {
  it.each([
    ['http://localhost:5173/a?b=1#c', 'http://localhost:5173/a?b=1#c'],
    ['http://127.0.0.1:5173/', 'http://localhost:5173/'],
    ['http://[::1]:8080/x', 'http://localhost:8080/x'],
    ['http://app.localhost:3000/', 'http://localhost:3000/'],
    ['http://0.0.0.0:8000/', 'http://localhost:8000/'],
    ['http://localhost./', 'http://localhost/'],
  ])('%s of an agent on another machine means that machine', (url, asked) => {
    expect(webTarget(url, agent('owner'))).toEqual(local(asked));
    expect(webTarget(url, agent('control'))).toEqual(local(asked));
  });

  it.each([
    'http://192.168.1.4/',
    'http://printer.local/',
    'https://10.0.0.1:8443/x',
    'http://[fd00::1]/',
  ])('%s waits for a click when an agent on another machine asked for it', (url) => {
    for (const who of [agent('owner'), agent('view'), agent('owner', false)])
      expect(webTarget(url, who)).toEqual({ kind: 'direct', url, byClick: true });
    expect(webTarget(url, null)).toEqual({ kind: 'direct', url });
  });

  it.each(['https://example.com/', 'file:///etc/passwd'])('%s is direct for any agent', (url) => {
    for (const who of [null, agent('owner'), agent('view'), agent('owner', false)])
      expect(webTarget(url, who)).toEqual({ kind: 'direct', url });
  });

  it('keeps today’s behavior for a local agent', () => {
    const url = 'https://localhost:1/';
    expect(webTarget(url, null)).toEqual({ kind: 'direct', url });
  });

  it.each([
    [agent('view'), 'http://localhost:1/', 'view_only'],
    [agent('view', false), 'http://localhost:1/', 'view_only'],
    [agent('control', false), 'http://localhost:1/', 'offline'],
    [agent('owner'), 'https://localhost:1/', 'https'],
    [agent('owner'), 'https://0.0.0.0:1/', 'https'],
  ] as const)('refuses (%#)', (who, url, reason) => {
    expect(webTarget(url, who)).toEqual({ kind: 'refused', reason });
  });
});

describe('webAgent', () => {
  it('is nobody for an agent on this computer', () => {
    expect(webAgent('s1', demoDirectory)).toBeNull();
    expect(webAgent('', demoDirectory)).toBeNull();
  });

  it('reads access, presence and the machine’s name from the directory', () => {
    expect(webAgent(qualify(MACHINES.sams, 'search'), demoDirectory)).toMatchObject({
      machine: MACHINES.sams,
      session: 'search',
      name: 'Sam’s laptop',
      level: 'view',
      online: true,
    });
    const id = qualify(MACHINES.workstation, 'deploy');
    expect(webAgent(id, demoDirectory)).toMatchObject({ level: 'owner', online: true });
    expect(webAgent(id, withOffline(demoDirectory, MACHINES.workstation))).toMatchObject({
      online: false,
    });
    expect(webAgent(id, null)).toMatchObject({ online: false });
  });
});
