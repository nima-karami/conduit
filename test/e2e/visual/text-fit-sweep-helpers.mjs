import { rm } from 'node:fs/promises';
import { cropFinding } from './text-fit.mjs';

const CROP_TIMEOUT_MS = 5000;
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/**
 * @template Session, Result
 * @param {{ launch: () => Promise<Session>, release: (session: Session) => Promise<void> | void,
 *   signal: AbortSignal, log?: (message: string) => void }} options
 * @param {(session: Session) => Promise<Result> | Result} run
 */
export async function withSweepPass({ launch, release, signal, log = console.error }, run) {
  signal.throwIfAborted();
  const opening = launch();
  let closing;
  const close = () =>
    (closing ??= opening
      .then(release, () => undefined)
      .catch((error) => {
        log(`  ! pass cleanup failed: ${messageOf(error)}`);
        return { error };
      }));
  const interrupt = () => {
    // A pending screenshot may not settle until its window closes.
    void close();
  };
  signal.addEventListener('abort', interrupt, { once: true });
  let result;
  let passFailure;
  try {
    const session = await opening;
    signal.throwIfAborted();
    result = await run(session);
  } catch (error) {
    passFailure = { error };
  } finally {
    signal.removeEventListener('abort', interrupt);
  }
  const cleanupFailure = await close();
  if (passFailure && cleanupFailure) {
    throw new AggregateError(
      [passFailure.error, cleanupFailure.error],
      messageOf(passFailure.error),
      { cause: passFailure.error },
    );
  }
  if (passFailure) throw passFailure.error;
  if (cleanupFailure) throw cleanupFailure.error;
  return result;
}

export async function captureSweepCrop(page, finding, path, { clip } = {}, log = console.log) {
  return cropFinding(page, finding, path, {
    clip,
    timeout: CROP_TIMEOUT_MS,
    onError: async (error) => {
      log(`  ! crop failed for ${path}: ${messageOf(error).split('\n')[0]}`);
      try {
        await rm(path, { force: true });
      } catch (removeError) {
        log(`  ! could not remove failed crop ${path}: ${messageOf(removeError)}`);
      }
    },
  });
}

export function applyRecropClips(findings, clips) {
  for (const finding of findings) {
    const clip = clips.get(finding.id);
    if (clip !== undefined) finding.clip = clip;
  }
}
