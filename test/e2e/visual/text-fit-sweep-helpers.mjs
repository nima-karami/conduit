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
  const close = () => (closing ??= opening.then(release, () => undefined));
  const interrupt = () => {
    // A pending screenshot may not settle until its window closes.
    void close().catch((error) => log(`  ! interrupted pass cleanup failed: ${messageOf(error)}`));
  };
  signal.addEventListener('abort', interrupt, { once: true });
  try {
    const session = await opening;
    signal.throwIfAborted();
    return await run(session);
  } finally {
    signal.removeEventListener('abort', interrupt);
    await close();
  }
}

export async function captureSweepCrop(page, finding, path, { clip } = {}, log = console.log) {
  return cropFinding(page, finding, path, {
    clip,
    timeout: CROP_TIMEOUT_MS,
    onError: (error) => log(`  ! crop failed for ${path}: ${messageOf(error).split('\n')[0]}`),
  });
}
