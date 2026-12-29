import * as z from '@conduit/protocol/zod-mini';
import { id, time } from './result';

export const machineIcon = z.enum([
  'monitor',
  'server',
  'laptop',
  'cloud',
  'chip',
  'home',
  'lab',
  'rocket',
  'star',
  'bolt',
]);
export type MachineIcon = z.infer<typeof machineIcon>;

/** What a machine has. Tolerant, like the rest here: a released reader must survive a field added later. */
export const machineCapacity = z.object({
  processors: z.int().check(z.positive()),
  /** Bytes. */
  memory: z.int().check(z.positive()),
  arch: z.string().check(z.maxLength(32)),
});
export type MachineCapacity = z.infer<typeof machineCapacity>;

export const machineLoad = z
  .object({
    /** Percent of all processors together. */
    processor: z.int().check(z.gte(0), z.lte(100)),
    /** The same, over the last 5 minutes, or as much of them as was measured. */
    processorRecent: z.int().check(z.gte(0), z.lte(100)),
    /** Bytes. What could be freed at once, such as file cache, is not used. */
    memoryUsed: z.int().check(z.nonnegative()),
    memoryTotal: z.int().check(z.positive()),
    /** Agents started so recently that the numbers above don't show them yet. */
    starting: z.int().check(z.nonnegative()),
  })
  .check(z.refine((load) => load.memoryUsed <= load.memoryTotal, 'more memory used than there is'));
export type MachineLoad = z.infer<typeof machineLoad>;

export const machineFacts = z.object({
  id,
  /** Null for a machine that joined before the Cloud kept this. */
  added: z.nullable(time),
  /** Null when its owner chose none, or for a name this version doesn't know. */
  icon: z.catch(z.nullable(machineIcon), null),
  /** Null until the machine has said it once. Stays while the machine is off. */
  capacity: z.nullable(machineCapacity),
  /** Null when the machine is off, too old to say, or was not asked yet. */
  load: z.nullable(machineLoad),
});
export type MachineFacts = z.infer<typeof machineFacts>;
