export type PatchArguments = { source: string; arg: unknown; patch: boolean };

export interface MainPatchApplication {
  evaluateHandle(
    run: (electron: unknown, payload: PatchArguments) => Promise<string>,
    payload: PatchArguments,
  ): Promise<{ jsonValue(): Promise<string>; dispose(): void | Promise<void> }>;
}

export function patchMain<Electron, Arg = undefined>(
  app: MainPatchApplication,
  patch: (electron: Electron, arg: Arg) => unknown,
  arg?: Arg,
): Promise<void>;

export function evaluateMain<Electron, Result, Arg = undefined>(
  app: MainPatchApplication,
  fn: (electron: Electron, arg: Arg) => Result,
  arg?: Arg,
): Promise<Awaited<Result>>;
