import { describeError, type LogRecord } from '@conduit/protocol/log-record';

/**
 * Records uncaught errors through `write`, which decides whether logging is on. The monitor event
 * only observes, so how the process ends doesn't change. Returns how to stop.
 * `rejections` is for Electron's main process, where a rejection never reaches the monitor.
 */
export function recordCrashes(
  write: (r: LogRecord) => void,
  o: { rejections?: boolean } = {},
): () => void {
  const record = (error: unknown) => {
    try {
      const data = { error: describeError(error) };
      write({ ts: Date.now(), level: 'fatal', scope: 'process', msg: 'uncaught error', data });
    } catch (failure) {
      // Throwing here would replace the error that is ending the process.
      process.stderr.write(`could not record an uncaught error: ${String(failure)}\n`);
    }
  };
  const rejected = (reason: unknown) => {
    record(reason);
    // Listening replaces the warning that would otherwise be printed.
    console.warn('Unhandled rejection', reason);
  };
  process.on('uncaughtExceptionMonitor', record);
  if (o.rejections) process.on('unhandledRejection', rejected);
  return () => {
    process.off('uncaughtExceptionMonitor', record);
    process.off('unhandledRejection', rejected);
  };
}
