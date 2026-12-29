import { type NetworkResult, name } from '@conduit/protocol/network/result';
import * as z from '@conduit/protocol/zod-mini';

export const runningUpdate = z.strictObject({
  version: z.string().check(z.minLength(1), z.maxLength(64)),
  since: z.number().check(z.int()).check(z.nonnegative()),
});
export type RunningUpdate = z.infer<typeof runningUpdate>;
export const machineSettings = z.strictObject({
  name,
  /** Whether Conduit starts with the computer. Null where the system gives no way to set it. */
  startsWithComputer: z.nullable(z.boolean()),
  remoteAccess: z.boolean(),
  updating: z.optional(runningUpdate),
  /** Tell the owner when an update failed after the engine handed it to the installer. */
  updateFailed: z.optional(
    z.strictObject({
      version: z.string().check(z.maxLength(64)),
      reason: z.optional(z.literal('repair_required')),
    }),
  ),
  /** A newer version this machine can install now. */
  update: z.nullable(z.strictObject({ version: z.string().check(z.maxLength(64)) })),
});
export type MachineSettings = z.infer<typeof machineSettings>;

/** One change at a time. Remote access can be turned off from anywhere, and on only at the machine itself. */
export const machineChange = z.discriminatedUnion('set', [
  z.strictObject({ set: z.literal('name'), to: name }),
  z.strictObject({ set: z.literal('startsWithComputer'), to: z.boolean() }),
  z.strictObject({ set: z.literal('remoteAccess'), to: z.boolean() }),
]);
export type MachineChange = z.infer<typeof machineChange>;

export const machineSetUp = z.strictObject({
  cli: z.string().check(z.minLength(1), z.maxLength(64)),
  step: z.enum(['install', 'login']),
});
export type MachineSetUp = z.infer<typeof machineSetUp>;

export interface MachineCalls {
  settings(): Promise<NetworkResult<MachineSettings>>;
  change(change: MachineChange): Promise<NetworkResult<MachineSettings>>;
  /** Installs `version`. Agents keep running. */
  // biome-ignore lint/suspicious/noConfusingVoidType: Existing installers return void. Only a duplicate carries the running update.
  update(version: string): Promise<NetworkResult<RunningUpdate | void>>;
  /** Opens a terminal there with the agent program's command typed but not run. */
  setUp(request: MachineSetUp): Promise<NetworkResult<{ session: string }>>;
}
