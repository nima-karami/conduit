import type { FolderCalls } from '@conduit/protocol/network/folders';
import { callsOn } from '../bridge';

export function foldersOn(machine: string | null): FolderCalls {
  return callsOn(machine).folders;
}
