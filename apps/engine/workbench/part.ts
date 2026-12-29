import type { z } from 'zod';
import { RpcFault } from '../transport/pipe';
import type { Reach } from './reach';

/**
 * One kind of work for one client: its files, its folders. It answers null to what isn't its own. `reach` says which
 * files this request may touch, and a part asks it about every path before the disk.
 */
export interface ClientPart {
  post(message: unknown, reach: Reach): Promise<void> | null;
  /** `reach` holds what may be changed. `reads` also holds what may only be read. */
  call(name: string, args: unknown[], reach: Reach, reads?: Reach): Promise<unknown> | null;
  close(): void;
}

export const typeOf = (message: unknown) =>
  typeof message === 'object' && message !== null && 'type' in message ? message.type : null;

export function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  // The issue can quote a path, and faults are logged.
  if (!result.success) throw new RpcFault('invalid', 'Invalid workbench arguments');
  return result.data;
}
