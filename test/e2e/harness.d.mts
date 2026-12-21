// Only the surface unit tests import; the harness is untyped JS.
import type { MainPatchApplication } from './main-process-patch.mjs';

export function ownHc(userDataDir: string, args: string[]): unknown;
export function finishScenario(code: number): Promise<never>;
export function cleanupProfiles(
  ...profiles: Array<{
    app?: { cleanup: () => Promise<void> };
    server?: { userData: string; stop: () => Promise<void> };
  }>
): Promise<void>;
export function pollUntil<T>(
  fn: () => T | Promise<T>,
  timeoutMs: number,
  intervalMs?: number,
): Promise<Exclude<Awaited<T>, false | 0 | '' | null | undefined> | null>;

export { evaluateMain } from './main-process-patch.mjs';

export function spyMain(app: MainPatchApplication, apiSpecs: Array<{ api: string }>): Promise<void>;
export function getSpyCalls(
  app: MainPatchApplication,
): Promise<Array<{ api: string; args: unknown[]; ts: number }>>;
export function clickNotification(app: MainPatchApplication, body: string): Promise<void>;
export function clearSpyCalls(app: MainPatchApplication): Promise<void>;
