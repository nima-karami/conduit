import { EXIT_WATCHDOG } from './smoke-select.mjs';

/**
 * Ends a scenario once, on a crash, a signal or when whoever reads its output is gone. Once only: reporting
 * into a closed pipe fails too, and a handler that answered its own failure would spin for ever.
 * @param {(code: number) => unknown} finish tears down and exits
 */
export function exitOnCrash(finish) {
  let ending = false;
  const end = async (crash, code = 2) => {
    if (ending) return;
    ending = true;
    try {
      if (crash !== undefined) console.error('[harness] uncaught:', crash?.stack || crash);
      await finish(code);
    } catch {
      process.exit(2);
    }
  };
  process.on('uncaughtException', (error) => end(error));
  process.on('unhandledRejection', (reason) => end(reason));
  for (const output of [process.stdout, process.stderr]) output.on('error', () => end());
  // Nothing else stops what a scenario detached: a signal skips every `finally`. A second one kills.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'])
    process.once(signal, () => end(undefined, EXIT_WATCHDOG));
}
