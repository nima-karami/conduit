import { split } from '@conduit/workspace/contracts/machine-id';

/** Clipboard paths use the spelling on disk. File operations keep their routed paths. */
export function clipboardPathText(...paths: string[]): string {
  return paths.map((path) => split(path).id).join('\n');
}
