/**
 * Renderer-side leveled logger (Slice B). Gives renderer code the same
 * `log.<level>(scope, msg, data?)` shape as the host logger, routing each call through the
 * existing `{ type: 'log', level, scope, message, data? }` channel to the host's single disk
 * writer (which gates + redacts before writing). Level NAMES match the host `LogLevel`.
 *
 * When the bridge is absent (fake-shell preview), there is no disk sink — fall back to the
 * console so a renderer-side failure is still visible. Never throws (a logging failure must
 * never crash the renderer).
 */

import { describeError } from '@conduit/protocol/log-record';
import { isHosted, logToHost } from './bridge';

type Level = 'error' | 'warn' | 'info' | 'debug' | 'trace';

function emit(
  level: Level,
  scope: string,
  message: string,
  data?: Record<string, unknown>,
  traceId?: string,
): void {
  try {
    if (isHosted) {
      // An `Error` can't cross to the app, so it is described here, once for every caller.
      const sent = data && 'error' in data ? { ...data, error: describeError(data.error) } : data;
      logToHost(message, { level, scope, data: sent, ...(traceId && { traceId }) });
      return;
    }
    const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
    fn(`[${scope}] ${message}`, data ?? '');
  } catch {
    /* logging must never throw into a caller */
  }
}

export const log = {
  error: (scope: string, message: string, data?: Record<string, unknown>) =>
    emit('error', scope, message, data),
  warn: (scope: string, message: string, data?: Record<string, unknown>, traceId?: string) =>
    emit('warn', scope, message, data, traceId),
  info: (scope: string, message: string, data?: Record<string, unknown>, traceId?: string) =>
    emit('info', scope, message, data, traceId),
  debug: (scope: string, message: string, data?: Record<string, unknown>) =>
    emit('debug', scope, message, data),
  trace: (scope: string, message: string, data?: Record<string, unknown>) =>
    emit('trace', scope, message, data),
};

// Test seam: the e2e suite drives the REAL renderer logger (not the raw `log` channel) to
// prove parity end-to-end. esbuild bundles this module, so it isn't importable from the page
// context — exposing it on a debug global is the one reliable way to invoke it under Playwright.
declare global {
  interface Window {
    __conduitLog?: typeof log;
  }
}
if (typeof window !== 'undefined') window.__conduitLog = log;
