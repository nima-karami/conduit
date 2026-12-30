import { type FolderCalls, folderRequests } from '@conduit/protocol/network/folders';
import { z } from 'zod';
import { type ClientPart, parsed } from '../part';

/** Folders ask for access themselves: browsing goes beyond the projects. */
export const createFoldersPart = (calls: FolderCalls): ClientPart => ({
  post: () => null,
  call: (name, args) => callFolders(calls, name, args),
  close() {},
});

function callFolders(calls: FolderCalls, call: string, args: unknown[]): Promise<unknown> | null {
  const q = <T>(schema: z.core.$ZodType<T>): T => parsed(z.tuple([schema]), args)[0];
  switch (call) {
    case 'folders.list':
      return calls.list(q(folderRequests.list));
    case 'folders.recent':
      parsed(z.tuple([]), args);
      return calls.recent();
    case 'folders.details':
      return calls.details(q(folderRequests.details));
    case 'folders.search':
      return calls.search(q(folderRequests.search));
    case 'folders.cancelSearch':
      return calls.cancelSearch(q(folderRequests.cancelSearch));
    case 'folders.create':
      return calls.create(q(folderRequests.create));
    default:
      return null;
  }
}
