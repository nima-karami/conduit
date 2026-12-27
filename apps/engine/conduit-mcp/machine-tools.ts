// The machine tool (spec 5.1) on the shared prepared() pipeline. Node-free: the network is a dep.

import type { Result } from '@conduit/workspace/conduit-mcp/types';
import type { ListMachinesOutput } from '@conduit/workspace/contracts/machines';
import {
  type ControlCallContext,
  type ControlHandlers,
  type Fail,
  fail,
  isFail,
  type Prepared,
  parseKeys,
} from './control-tools';
import type { NetworkPort } from './remote-routing';
import type { Caller } from './tools';

export interface MachineToolDeps {
  network(): NetworkPort | undefined;
  /** What open_session itself would be told, for a call that names no folder here. */
  mayOpen(caller: Caller): boolean;
}

export interface MachineHandlers {
  prepareListMachines(
    caller: Caller,
    raw: unknown,
    ctx: Pick<ControlCallContext, 'signal'>,
  ): Promise<Result<Prepared<ListMachinesOutput>>>;
}

const noNetwork = (): Fail =>
  fail('host_unavailable', "machines aren't available: Conduit's network isn't running", {
    hint: 'try again once Conduit has started',
  });

export function createMachineTools(
  deps: MachineToolDeps,
  prepared: ControlHandlers['prepared'],
): MachineHandlers {
  return {
    prepareListMachines: (caller, raw, { signal }) =>
      prepared('list_machines', caller, async () => {
        const o = parseKeys(raw, []);
        if (isFail(o)) return o;
        const network = deps.network();
        if (network === undefined) return noNetwork();
        return {
          summary: { tool: 'list_machines' },
          exec: async (token) => {
            token.keep();
            const mayOpen = deps.mayOpen(caller);
            return { ok: true, value: await network.measuredMachines({ mayOpen, signal }) };
          },
        };
      }),
  };
}
