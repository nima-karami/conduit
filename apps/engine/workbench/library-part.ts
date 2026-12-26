import type { Principal } from '@conduit/protocol/network/access';
import type { FolderCalls } from '@conduit/protocol/network/folders';
import {
  type LibraryCopyCalls,
  type LibraryMachineCalls,
  libraryCopyRequests,
  libraryMachineRequests,
} from '@conduit/workspace/contracts/client-host';
import { z } from 'zod';
import { RpcFault } from '../transport/pipe';
import { type ClientPart, parsed } from './part';

/** One client's Library calls. What it returns follows sign-ins, so it is asked again for each request. */
export type LibraryFor = (
  caller: Principal | 'local',
) => () => LibraryMachineCalls & LibraryCopyCalls;

const PREFIX = 'library.';
type Calls = LibraryMachineCalls & LibraryCopyCalls;
type Name = keyof Calls;
const requests = { ...libraryMachineRequests, ...libraryCopyRequests };
const isName = (name: string): name is Name => Object.hasOwn(requests, name);

/** The Library itself says who may do what. */
export function createLibraryPart(
  library: LibraryFor | null,
  who: Principal | 'local',
  folders: Pick<FolderCalls, 'list'>,
): ClientPart {
  // Kept for the client's life: a preview and its confirmation belong together.
  const calls = library?.(who);
  async function run<K extends Name>(name: K, args: unknown[]) {
    const schema: z.ZodType<object> = requests[name];
    const [request] = parsed(z.tuple([schema]), args);
    if (!calls) throw new RpcFault('unavailable', 'Sign in to use Library.');
    const checked =
      'root' in request && typeof request.root === 'string'
        ? { ...request, root: await opened(request.root) }
        : request;
    return (calls()[name] as (request: unknown) => ReturnType<Calls[K]>)(checked);
  }
  /** The real folder, if the folder browser would open it for this client. */
  async function opened(path: string) {
    const folder = await folders.list({ path, hidden: false });
    if (folder.ok) return folder.value.path;
    throw new RpcFault('not_found', 'Folder unavailable.');
  }
  return {
    post: () => null,
    call(call, args) {
      const name = call.startsWith(PREFIX) ? call.slice(PREFIX.length) : '';
      return isName(name) ? run(name, args) : null;
    },
    close() {},
  };
}
