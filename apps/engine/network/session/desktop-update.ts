import type { MachineCalls } from '@conduit/workspace/contracts/machine-settings';
import { z } from 'zod';

const report = z.strictObject({ version: z.string().min(1).max(64).nullable() });
export function createDesktopUpdate(emit: (connection: number, version: string) => void) {
  let offer: { connection: number; version: string } | undefined;
  const install: MachineCalls['update'] = async (version) => {
    if (!offer || version !== offer.version) return { ok: false, error: 'stale' };
    const { connection } = offer;
    // The Desktop checks whether it may close. A second request needs a new offer.
    offer = undefined;
    emit(connection, version);
    return { ok: true, value: undefined };
  };
  return {
    install,
    offer: () => offer?.version ?? null,
    handle(connection: number, params: unknown) {
      const parsed = report.safeParse(params);
      if (!parsed.success) return false;
      const { version } = parsed.data;
      offer = version === null ? undefined : { connection, version };
      return true;
    },
    disconnected(connection: number) {
      if (offer?.connection === connection) offer = undefined;
    },
  };
}
