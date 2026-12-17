// The three machine tools (spec 5.1) on the shared prepared() pipeline. Node-free: the network,
// the clock and the timer are deps, so the connect budget is testable with fake timers.
import {
  type ConnectMachineOk,
  type ConnectMachineResult,
  type ListMachinesOutput,
  type MachineError,
  machineSharingNotice,
} from '../contracts/machines';
import {
  type CallBudget,
  type ControlCallContext,
  type ControlHandlers,
  type Fail,
  fail,
  isFail,
  type Prepared,
  parseKeys,
} from './control-tools';
import { machineToolError } from './machine-errors';
import { isKnownMachine, type NetworkPort } from './remote-routing';
import { MACHINE_ARG } from './tool-schemas';
import type { Caller } from './tools';
import type { Result } from './types';

/**
 * spec 7: a connect_machine call's wall clock, from the moment the call arrives: the owner's ask
 * counts too, so a wired Codex call stays under its 180 s MCP timeout.
 */
export const CONNECT_BUDGET_MS = 120_000;

export interface MachineToolDeps {
  network(): NetworkPort | undefined;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface MachineHandlers {
  prepareListMachines(caller: Caller, raw: unknown): Promise<Result<Prepared<ListMachinesOutput>>>;
  prepareConnectMachine(
    caller: Caller,
    raw: unknown,
    ctx: ControlCallContext,
  ): Promise<Result<Prepared<ConnectMachineOk>>>;
  prepareDisconnectMachine(
    caller: Caller,
    raw: unknown,
  ): Promise<Result<Prepared<{ machine: string; state: 'down' }>>>;
}

/** The budget ran out: the same answer the network gives for a dial that never reached up. */
const TIMED_OUT_ERROR: MachineError = { code: 'ssh_unreachable', detail: { detail: 'timeout' } };
const TIMED_OUT: ConnectMachineResult = { ok: false, error: TIMED_OUT_ERROR };

const noNetwork = (): Fail =>
  fail('host_unavailable', "machines aren't available: Conduit's network isn't running", {
    hint: 'try again once Conduit has started',
  });

function machineArg(raw: unknown): string | Fail {
  const o = parseKeys(raw, [MACHINE_ARG]);
  if (isFail(o)) return o;
  if (typeof o.machine !== 'string' || o.machine.length === 0)
    return fail('invalid_args', 'machine must be a non-empty string');
  return o.machine;
}

export function createMachineTools(
  deps: MachineToolDeps,
  prepared: ControlHandlers['prepared'],
): MachineHandlers {
  /** The call's deadline, started at arrival; the ask and the dial both run under it. */
  function startBudget(machine: string): CallBudget {
    const controller = new AbortController();
    const timer = deps.setTimer(() => controller.abort(), CONNECT_BUDGET_MS);
    return {
      signal: controller.signal,
      deadlineMs: deps.now() + CONNECT_BUDGET_MS,
      expired: machineToolError(TIMED_OUT_ERROR, machine),
      dispose: () => deps.clearTimer(timer),
    };
  }

  /** The dial under the call's signal: when the budget or the cancel fires, it answers at once. */
  async function connect(
    network: NetworkPort,
    machine: string,
    signal: AbortSignal,
  ): Promise<Result<ConnectMachineOk>> {
    if (signal.aborted) return { ok: false, error: machineToolError(TIMED_OUT_ERROR, machine) };
    // The port honours its signal, but the budget is the tool's promise, so it holds even if not.
    const expired = new Promise<ConnectMachineResult>((resolve) => {
      signal.addEventListener('abort', () => resolve(TIMED_OUT), { once: true });
    });
    const r = await Promise.race([network.connectMachine(machine, signal), expired]);
    return r.ok
      ? { ok: true, value: r.value }
      : { ok: false, error: machineToolError(r.error, machine) };
  }

  return {
    prepareListMachines: (caller, raw) =>
      prepared('list_machines', caller, async () => {
        const o = parseKeys(raw, []);
        if (isFail(o)) return o;
        const network = deps.network();
        if (network === undefined) return noNetwork();
        return {
          summary: { tool: 'list_machines' },
          exec: async (token) => {
            token.keep();
            return { ok: true, value: { machines: network.listMachines() } };
          },
        };
      }),

    prepareConnectMachine: (caller, raw, ctx) =>
      prepared('connect_machine', caller, async () => {
        const machine = machineArg(raw);
        if (isFail(machine)) return machine;
        const network = deps.network();
        if (network === undefined) return noNetwork();
        const budget = startBudget(machine);
        const newMachine = !isKnownMachine(network.listMachines(), machine);
        return {
          summary: {
            tool: 'connect_machine',
            machine,
            newMachine,
            ...(newMachine ? { sharingNotice: machineSharingNotice(machine) } : {}),
          },
          budget,
          exec: async (token) => {
            token.keep();
            return connect(network, machine, AbortSignal.any([ctx.signal, budget.signal]));
          },
        };
      }),

    prepareDisconnectMachine: (caller, raw) =>
      prepared('disconnect_machine', caller, async () => {
        const machine = machineArg(raw);
        if (isFail(machine)) return machine;
        const network = deps.network();
        if (network === undefined) return noNetwork();
        return {
          summary: { tool: 'disconnect_machine', machine },
          exec: async (token) => {
            token.keep();
            const r = await network.disconnectMachine(machine);
            return r.ok
              ? { ok: true, value: r.value }
              : { ok: false, error: machineToolError(r.error, machine) };
          },
        };
      }),
  };
}
