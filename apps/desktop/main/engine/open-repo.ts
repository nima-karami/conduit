import type { OsOpenPicker } from '@conduit/workspace/os-open';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { ServerCallError } from './server-client';

type Start = Extract<WebviewToHost, { type: 'openRepo' }>;
type OpenRepoError = NonNullable<Extract<HostToWebview, { type: 'openRepo:result' }>['error']>;

/** What the person chose, for sessions.create. Its id makes a retry of the same start safe. */
export function startOptions(m: Start) {
  return {
    ...(m.confirm !== undefined ? { confirm: m.confirm } : {}),
    ...(Array.isArray(m.roots) ? { roots: m.roots } : {}),
    ...(typeof m.projectId === 'string' ? { projectId: m.projectId } : {}),
    ...(typeof m.space === 'string' ? { space: m.space } : {}),
    ...(typeof m.launchId === 'string' ? { launchId: m.launchId } : {}),
    ...(m.brief !== undefined ? { brief: m.brief } : {}),
    ...(m.firstMessage !== undefined ? { firstMessage: m.firstMessage } : {}),
  };
}
export type StartOptions = Partial<ReturnType<typeof startOptions>>;

const REFUSALS: ReadonlySet<string> = new Set<OpenRepoError>([
  'home-missing',
  'invalid-path',
  'unknown-agent',
  'unknown-space',
  'session-ended',
  'start-changed',
  'access-ended',
  'start-failed',
  'message-invalid',
  'messaging-off',
  'brief-unreadable',
  'brief-too-large',
  'brief-invalid',
  'brief-io',
]);
const isRefusal = (message: string): message is OpenRepoError => REFUSALS.has(message);
/** sessions.create refuses with an RPC error whose message is the reply's own word for it. */
export const openRepoErrorOf = (error: unknown): OpenRepoError | undefined =>
  error instanceof ServerCallError && isRefusal(error.message) ? error.message : undefined;

const NOT_ANSWERED: ReadonlySet<ServerCallError['kind']> = new Set([
  'disconnected',
  'timeout',
  'server_stopping',
]);
/** A start that was sent may have opened its agent, so the client asks again with the same id. */
export function openRepoLost(error: unknown) {
  if (error instanceof ServerCallError) {
    if (error.sent) return { checking: true } as const;
    if (!NOT_ANSWERED.has(error.kind))
      return { error: 'start-failed', message: error.message } as const;
  }
  return { error: 'server-unavailable' } as const;
}

const failureOf = (error: unknown) => {
  const refused = openRepoErrorOf(error);
  return refused ? { error: refused } : openRepoLost(error);
};
/**
 * The reply for a start that threw. Without one a dialog waits, then says it may have started.
 * Nothing when nobody asked and there is no refusal word: the error channel says it then.
 */
export const openRepoFailure = (error: unknown, asked: boolean) =>
  asked || openRepoErrorOf(error) ? failureOf(error) : undefined;
/** The person asked for a folder, so an automatic open that fails asks them what to do. */
export const failedOsOpenPicker = (picker: OsOpenPicker, error: unknown): OsOpenPicker => ({
  ...picker,
  selectedSessionId: null,
  startFailure: failureOf(error),
});
