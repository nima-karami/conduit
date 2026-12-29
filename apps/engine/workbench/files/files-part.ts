import { RpcFault } from '../../transport/pipe';
import { type ClientPart, parsed, typeOf } from '../part';
import { fileArguments, fileMessages } from './file-arguments';
import { createWindowFiles, type FileCalls, type WindowFilesDeps } from './window-files';

const isFileCall = (name: string): name is keyof FileCalls => Object.hasOwn(fileArguments, name);
const messages: ReadonlySet<unknown> = new Set(['readDir', 'readFile', 'md:image', 'watchFiles']);

export interface FilesPartDeps extends WindowFilesDeps {
  /** What was done and how it ended, with the reason a download was refused. Never which file. */
  done(what: string, ok: boolean, code?: string): void;
}

export function createFilesPart(d: FilesPartDeps): ClientPart {
  const files = createWindowFiles(d);
  return {
    post(message, reach) {
      if (!messages.has(typeOf(message))) return null;
      const taken = files.post(parsed(fileMessages, message), reach);
      if (!taken) throw new RpcFault('invalid', 'Unknown workbench message');
      return taken;
    },
    call(name, args, reach, reads) {
      if (!isFileCall(name)) return null;
      return callFiles(files.calls(reach, reads), name, args).then((result) => {
        // An upload and a file in parts have a call for each part, and nobody asks for a tree.
        const goesOn =
          name === 'readFileChunk' &&
          result.ok &&
          parsed(fileArguments.readFileChunk, args)[0].offset > 0;
        if (name !== 'upload' && name !== 'readTree' && !goesOn) {
          const op = name === 'fsMutate' ? ` ${parsed(fileArguments.fsMutate, args)[0].op}` : '';
          const code =
            name === 'readFileChunk' && 'code' in result ? String(result.code) : undefined;
          d.done(`${name}${op}`, result.ok, code);
        }
        return result;
      });
    },
    close: () => void files.close(),
  };
}

/** Runs on what the schema read, which is also what access was asked about. */
async function callFiles(
  calls: FileCalls,
  call: keyof FileCalls,
  args: unknown[],
): Promise<{ ok: boolean }> {
  switch (call) {
    case 'writeFile':
      return calls.writeFile(...parsed(fileArguments.writeFile, args));
    case 'fsMutate':
      return calls.fsMutate(...parsed(fileArguments.fsMutate, args));
    case 'fsMove':
      return calls.fsMove(...parsed(fileArguments.fsMove, args));
    case 'fsCopy':
      return calls.fsCopy(...parsed(fileArguments.fsCopy, args));
    case 'readFileChunk':
      return calls.readFileChunk(...parsed(fileArguments.readFileChunk, args));
    case 'readTree':
      return calls.readTree(...parsed(fileArguments.readTree, args));
    case 'upload':
      return calls.upload(...parsed(fileArguments.upload, args));
  }
}
