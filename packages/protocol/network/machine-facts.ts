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

/** Tolerant on purpose: a released reader must survive a field added later. */
export const machineLoad = z
  .object({
    /** Percent of all processors together. */
    processor: z.int().min(0).max(100),
    /** Bytes. What could be freed at once, such as file cache, is not used. */
    memoryUsed: z.int().nonnegative(),
    memoryTotal: z.int().positive(),
  })
  .refine((load) => load.memoryUsed <= load.memoryTotal, 'more memory used than there is');
export type MachineLoad = z.infer<typeof machineLoad>;

export const machineFacts = z.object({
  id,
  /** Null for a machine that joined before the Cloud kept this. */
  added: time.nullable(),
  /** Null when its owner chose none, or for a name this version doesn't know. */
  icon: machineIcon.nullable().catch(null),
  /** Null when the machine is off, too old to say, or was not asked yet. */
  load: machineLoad.nullable(),
});
export type MachineFacts = z.infer<typeof machineFacts>;
