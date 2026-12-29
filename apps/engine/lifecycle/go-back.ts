import type { EnsureDeps } from './ensure-server';
import { waitFor } from './ensure-server';

const WAIT_MS = 30_000;
/** An app that is still open starts its engine again as soon as the old one is gone. */
const STAYS_GONE_MS = 5_000;

export type GoBackDeps = Pick<
  EnsureDeps,
  'hello' | 'restart' | 'supervisorLive' | 'sleep' | 'now'
> & {
  /** The names of the files that were put back. */
  restore(): string[];
};

/**
 * `main.js --go-back`, run before an older version is installed: ends the engine the way an update does, so the
 * agents keep running, then puts back what the older one couldn't read. Answers what to tell the person.
 * see docs/specs/2026-12-26-preview-and-stable.md §6
 */
export async function goBack(d: GoBackDeps): Promise<{ ok: boolean; lines: string[] }> {
  const failed = (line: string) => ({ ok: false, lines: [line, 'No file was changed.'] });
  const running = async () => (await d.hello()) !== null || (await d.supervisorLive());
  if ((await d.hello()) !== null) {
    const refused = await d.restart();
    if (refused !== null) return failed(`Conduit's background service refused to stop: ${refused}`);
  } else if (await d.supervisorLive()) {
    return failed("Conduit's background service is running but doesn't answer. Try again.");
  }
  const gone = await waitFor(d, WAIT_MS, async () => ((await running()) ? null : true));
  if (gone === null) return failed("Conduit's background service didn't stop.");
  const back = await waitFor(d, STAYS_GONE_MS, async () => ((await running()) ? true : null));
  if (back) return failed('Conduit is still open. Quit it, then run this again.');
  const files = d.restore();
  return {
    ok: true,
    lines: [
      "Conduit's background service has stopped. Your agents keep running.",
      files.length
        ? `Put back from the backup: ${files.join(', ')}.`
        : 'No file had to be put back.',
      'Now install the older version.',
    ],
  };
}
