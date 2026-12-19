export type PatchArguments = { source: string; arg: unknown };

export interface MainPatchApplication {
  evaluateHandle(
    run: (electron: unknown, payload: PatchArguments) => Promise<void>,
    payload: PatchArguments,
  ): Promise<{ dispose(): void | Promise<void> }>;
}

export function patchMain<Electron, Arg = undefined>(
  app: MainPatchApplication,
  patch: (electron: Electron, arg: Arg) => unknown,
  arg?: Arg,
): Promise<void>;
