export function checkSceneStills(
  page: {
    evaluate(callback: (...args: never[]) => unknown, argument: unknown): Promise<unknown>;
  },
  looks: readonly { background: string; colour: string }[],
  diagnosticsDir: string,
): Promise<string[]>;
