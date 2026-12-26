import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import * as z from 'zod';

const removal = z.strictObject({
  origin: z.url(),
  person: z.uuid(),
  machine: z.uuid(),
  client: z.uuid(),
  step: z.enum(['queued', 'cloud', 'leave', 'sign-out']),
});
export type Removal = z.infer<typeof removal>;

// This survives clearing the client keys. Only the ids and the next step belong here.
export function removalStore(file?: string, report?: (error: unknown) => void) {
  let memory: Removal | undefined;
  return {
    async load(): Promise<Removal | undefined> {
      if (!file) return memory;
      try {
        return removal.parse(JSON.parse(await readFile(file, 'utf8')));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
        if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
        await rename(file, `${file}.unreadable.${randomUUID()}`);
        report?.(new ChannelClosed('invalid'));
        return;
      }
    },
    async save(next?: Removal) {
      if (!file) {
        memory = next;
        return;
      }
      if (!next) return rm(file, { force: true });
      const temp = `${file}.${randomUUID()}`;
      try {
        await writeFile(temp, JSON.stringify(removal.parse(next)), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
    },
  };
}
