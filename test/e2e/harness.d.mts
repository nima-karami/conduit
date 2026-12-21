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

interface MainProcessEvaluator {
  evaluate(callback: (electron: object, arg: unknown) => unknown, arg?: unknown): Promise<unknown>;
}

export function spyMain(app: MainPatchApplication, apiSpecs: Array<{ api: string }>): Promise<void>;
export function getSpyCalls(app: {
  evaluateHandle(callback: () => Promise<string>): Promise<{
    jsonValue(): Promise<string>;
    dispose(): void | Promise<void>;
  }>;
}): Promise<Array<{ api: string; args: unknown[]; ts: number }>>;
export function clickNotification(app: MainProcessEvaluator, body: string): Promise<void>;
export function clearSpyCalls(app: MainProcessEvaluator): Promise<void>;
