import { judgePersistedVersion } from '@conduit/workspace/contracts/session-identity';
import { z } from 'zod';

// Only what the one-time "links replaced" notice says. Anything else in these files is ignored.
const link = z.object({
  machineId: z.string().regex(/^m-[0-9a-f]{8}$/),
  name: z.string(),
});
const named = z.object({ name: z.string() });
const schemas = {
  'network/links.json': z.object({
    links: z.array(
      link.extend({ machine: z.object({ os: z.enum(['windows', 'linux', 'macos']) }).nullish() }),
    ),
  }),
  'network/guest-links.json': z.object({ links: z.array(link) }),
  'network/outbox.json': z.object({
    entries: z.array(
      z.object({
        addresses: z.array(z.string()),
        message: z.object({ subject: z.string(), body: z.string(), attachments: z.array(named) }),
        attachmentRefs: z.array(named).optional(),
      }),
    ),
  }),
};

/** Null for a file that is damaged or from a newer version: the caller keeps it. */
export function readOldFile<F extends keyof typeof schemas>(
  file: F,
  text: string,
): z.infer<(typeof schemas)[F]> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const version = z.object({ version: z.unknown() }).safeParse(raw);
  if (!version.success || judgePersistedVersion(file, version.data.version) !== 'read') return null;
  const parsed = schemas[file].safeParse(raw);
  return parsed.success ? (parsed.data as z.infer<(typeof schemas)[F]>) : null;
}
