export class RepairRequired extends Error {}
export function checkRollback(
  unattended: boolean,
  previous: { version: string; origin: string } | null,
  live: { serverVersion: string; cloudOrigin?: string | null } | null,
) {
  if (
    unattended &&
    (!previous ||
      (live && (previous.version !== live.serverVersion || previous.origin !== live.cloudOrigin)))
  )
    throw new RepairRequired(
      'Run the installer on this computer to repair Conduit before updating. The previous engine cannot be restored.',
    );
}

export async function switchEngine(
  ensure: () => Promise<void>,
  activate: () => Promise<void>,
  restore: () => Promise<void>,
  signal?: AbortSignal,
) {
  try {
    signal?.throwIfAborted();
    await ensure();
    signal?.throwIfAborted();
    await activate();
  } catch (e) {
    try {
      await restore();
    } catch (previous) {
      throw new AggregateError(
        [e, previous],
        `Installation failed: ${e instanceof Error ? e.message : String(e)}. Could not restore the previous engine: ${previous instanceof Error ? previous.message : String(previous)}. Run the installer again.`,
      );
    }
    throw e;
  }
}
