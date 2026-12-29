import type {
  AppliedState,
  Collection,
  LibraryChange,
  LibraryVersion,
  treeEntry,
} from '@conduit/protocol/network/library';
import * as z from '@conduit/protocol/zod-mini';
export type Harness = AppliedState['harness'];
export type Choice = { harness: Harness; path: string; choice: 'mine' | 'library' };
export type Preview = {
  token: string;
  files: { path: string; harness: Harness; before: string | null; after: string | null }[];
  conflicts: { harness: Harness; path: string; reason: string }[];
  interrupted: Harness[];
};
export type FolderPreview = {
  token: string;
  name: string;
  files: string[];
  excluded: { path: string; reason: string }[];
  total: number;
  agentRoles: string[];
  collection: Pick<Collection, 'id' | 'name' | 'paths'>;
};
export type LocalStatus = {
  /** Local proposals lost on sign-out, including refused drafts kept for recovery. */
  unsent: number;
  folders: {
    prefix: string;
    state: 'unavailable' | 'connected' | 'conflict';
    conflicts: string[];
  }[];
  imports: { id: string; name: string }[];
  roles: string[];
  refused: { id: string; error: string; files: LibraryChange['files'] }[];
};

const network = z.uuid(),
  token = z.uuid(),
  harness = z.enum(['claude', 'codex']),
  path = z.string().check(z.minLength(1), z.maxLength(4096)),
  prefix = path;
const choice = z.enum(['mine', 'library']);
const decision = z.strictObject({ path, harness, choice });
const choices = z.array(decision).check(z.maxLength(4096));
type Content = { text: string } | { base64: string };
/** Both sides of a connected folder's conflict; null where the file is missing on that side. */
export type FolderComparison =
  | { mine: Content | null; library: Content | null }
  /** This machine's file is one the Library would never read. */
  | { withheld: 'too_large' | 'secret' | 'excluded' };

export const libraryMachineRequests = {
  status: z.strictObject({ network }),
  /** `root`: a folder on that machine that the client chose itself, with the folder browser. */
  folder: z.strictObject({
    network,
    existing: z.optional(z.string().check(z.minLength(1), z.maxLength(128))),
    root: z.optional(path),
  }),
  connect: z.strictObject({ network, token, collection: z.uuid() }),
  disconnect: z.strictObject({ network, prefix }),
  locate: z.strictObject({ network, prefix, root: z.optional(path) }),
  resolveFolder: z.strictObject({ network, prefix, path, choice }),
  folderCompare: z.strictObject({ network, prefix, path }),
  preview: z.strictObject({ network, choices }),
  confirm: z.strictObject({ network, token, choices }),
  compare: z.strictObject({ network, harness, path }),
  resolve: z.strictObject({ network, token, decision }),
  off: z.strictObject({ network, harness }),
  discard: z.strictObject({ network, harness }),
} as const;
type Request<K extends keyof typeof libraryMachineRequests> = z.infer<
  (typeof libraryMachineRequests)[K]
>;
export interface LibraryMachineCalls {
  status(request: Request<'status'>): Promise<LocalStatus>;
  folder(request: Request<'folder'>): Promise<FolderPreview | null>;
  connect(request: Request<'connect'>): Promise<LibraryChange[]>;
  disconnect(request: Request<'disconnect'>): Promise<void>;
  locate(request: Request<'locate'>): Promise<void>;
  resolveFolder(request: Request<'resolveFolder'>): Promise<void>;
  folderCompare(request: Request<'folderCompare'>): Promise<FolderComparison>;
  preview(request: Request<'preview'>): Promise<Preview>;
  confirm(request: Request<'confirm'>): Promise<void>;
  compare(
    request: Request<'compare'>,
  ): Promise<{ token: string; mine: string | null; library: string | null }>;
  resolve(request: Request<'resolve'>): Promise<void>;
  off(request: Request<'off'>): Promise<void>;
  discard(request: Request<'discard'>): Promise<void>;
}

/** The copy this machine keeps of what its owner may read, as of the last time it reached Conduit Cloud. */
export type LibraryCopy = {
  network: string;
  person: string;
  /** For a window that came up without Conduit Cloud, and so has no list of networks. */
  networks: { id: string; name: string; owner: string }[];
  updated: number;
  head: LibraryVersion | null;
  collections: Collection[];
  entries: z.infer<typeof treeEntry>[];
};
export const libraryCopyRequests = {
  copy: z.strictObject({ network: z.optional(network) }),
  copyFile: z.strictObject({ network, path }),
} as const;
type CopyRequest<K extends keyof typeof libraryCopyRequests> = z.infer<
  (typeof libraryCopyRequests)[K]
>;
/**
 * For this computer's own Desktop window only. Kept apart from LibraryMachineCalls so that no other client has
 * them and no call rule lets a relayed call through.
 */
export interface LibraryCopyCalls {
  /** Null when there is no copy of that network, or it is too old to open. */
  copy(request: CopyRequest<'copy'>): Promise<LibraryCopy | null>;
  copyFile(request: CopyRequest<'copyFile'>): Promise<{ text: string } | { base64: string }>;
}
