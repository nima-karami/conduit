import * as z from 'zod';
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
  processors: z.int().positive(),
  /** Bytes. */
  memory: z.int().positive(),
  arch: z.string().max(32),
});
export type MachineCapacity = z.infer<typeof machineCapacity>;

export const machineLoad = z
  .object({
    /** Percent of all processors together. */
    processor: z.int().min(0).max(100),
    /** The same, over the last 5 minutes, or as much of them as was measured. */
    processorRecent: z.int().min(0).max(100),
    /** Bytes. What could be freed at once, such as file cache, is not used. */
    memoryUsed: z.int().nonnegative(),
    memoryTotal: z.int().positive(),
    /** Agents started so recently that the numbers above don't show them yet. */
    starting: z.int().nonnegative(),
  })
  .refine((load) => load.memoryUsed <= load.memoryTotal, 'more memory used than there is');
export type MachineLoad = z.infer<typeof machineLoad>;

export const machineFacts = z.object({
  id,
  /** Null for a machine that joined before the Cloud kept this. */
  added: time.nullable(),
  /** Null when its owner chose none, or for a name this version doesn't know. */
  icon: machineIcon.nullable().catch(null),
  /** Null until the machine has said it once. Stays while the machine is off. */
  capacity: machineCapacity.nullable(),
  /** Null when the machine is off, too old to say, or was not asked yet. */
  load: machineLoad.nullable(),
});
export type MachineFacts = z.infer<typeof machineFacts>;
