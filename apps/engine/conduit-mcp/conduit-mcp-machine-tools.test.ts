import { describe, expect, it } from 'vitest';
import type { Result } from '../../../packages/workspace/conduit-mcp/types';
import type { MachineView } from '../../../packages/workspace/contracts/machines';
import { type ControlHandlers, isFail, type Prepared } from './control-tools';
import { createMachineTools, type MachineToolDeps } from './machine-tools';
import type { NetworkPort } from './remote-routing';
import { toolSchemas } from './tool-schemas';
import type { Caller } from './tools';

const CALLER: Caller = { handle: 'claude-1', sessionId: 's1' };
const VIEW: MachineView = {
  machine: 'win-box',
  machine_id: 'm-0000000a',
  target: 'win-box',
  state: 'up',
  mode: 'full',
  os: 'windows',
  arch: 'x64',
  conduit_version: '1.4.0',
  agents: ['claude'],
  sessions: 2,
  last_seen: '2026-11-16T10:00:00.000Z',
  survives_logout: true,
};
/** The pipeline the host gives control tools, minus the rate budget and the ask. */
const prepared: ControlHandlers['prepared'] = async (_tool, _caller, check) => {
  const c = await check({
    sessionId: 's1',
    home: '/w',
    spend: () => ({ refund: () => undefined, keep: () => undefined }),
  });
  if ('done' in c) return { ok: true, value: { done: c.done } };
  if (isFail(c)) return c;
  const token = { refund: () => undefined, keep: () => undefined };
  return {
    ok: true,
    value: {
      summary: c.summary,
      routesUi: false,
      alwaysAsk: c.alwaysAsk === true,
      run: () => c.exec(token),
      release: () => undefined,
    },
  };
};

function portWith(over: Partial<NetworkPort>): NetworkPort {
  const unused = (): never => {
    throw new Error('not used by the machine tools');
  };
  return {
    hasPeer: () => null,
    remoteEntries: unused,
    resolve: unused,
    enqueue: unused,
    waitReading: unused,
    peerCapabilitiesOf: unused,
    onChange: unused,
    call: unused,
    listMachines: () => [],
    selfName: () => 'this-machine',
    ownLinkName: unused,
    ownMachines: unused,
    ...over,
  };
}

function rig(network: NetworkPort | undefined) {
  const deps: MachineToolDeps = { network: () => network };
  return { tools: createMachineTools(deps, prepared) };
}

/** Prepare, then run: a result known without acting is returned as it is. */
async function runOf<T>(r: Result<Prepared<T>>): Promise<Result<T>> {
  if (!r.ok) return r;
  const p = r.value;
  if ('done' in p) return p.done;
  return p.run();
}

describe('list_machines', () => {
  it('returns the pinned machines as an object, one view each (MCP structuredContent is an object)', async () => {
    const { tools } = rig(portWith({ listMachines: () => [VIEW] }));
    expect(await runOf(await tools.prepareListMachines(CALLER, {}))).toEqual({
      ok: true,
      value: { machines: [VIEW] },
    });
  });

  it('takes no arguments', async () => {
    const { tools } = rig(portWith({}));
    const r = await runOf(await tools.prepareListMachines(CALLER, { extra: true }));
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
  });

  it('without a network it says host_unavailable, not an empty list', async () => {
    const { tools } = rig(undefined);
    const r = await runOf(await tools.prepareListMachines(CALLER, {}));
    expect(r).toMatchObject({ ok: false, error: { code: 'host_unavailable' } });
  });
});

describe('machine tool schemas (spec 5.1)', () => {
  const byName = (name: string) => {
    const s = toolSchemas().find((t) => t.name === name);
    if (!s) throw new Error(`no schema for ${name}`);
    return s;
  };

  it('list_machines takes no arguments', () => {
    const s = byName('list_machines');
    expect(s.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {},
    });
  });

  it('exposes no tool for editing machine configuration or permissions', () => {
    const names = toolSchemas().map(({ name }) => name);
    expect(
      names.filter((name) => /(?:config|settings|session_rules|policy|permission)/.test(name)),
    ).toEqual([]);
  });

  it('the machine tool is in the catalog, in TOOL_NAMES order', () => {
    const names = toolSchemas().map((s) => s.name);
    expect(names.slice(-4)).toEqual([
      'list_machines',
      'browse_library',
      'search_library',
      'read_library',
    ]);
  });
});
