import * as z from '@conduit/protocol/zod-mini';

const path = z.string().check(z.minLength(1), z.maxLength(32_768));
export const folderEntry = z.strictObject({
  name: z.string().check(z.minLength(1), z.maxLength(1024)),
  path,
  access: z.enum(['ok', 'denied', 'blocked']),
});
export type FolderEntry = z.infer<typeof folderEntry>;
export const FOLDER_LIST_MAX = 5000;
/** Folders checked before the names are sent: more than a screen of them. The rest come with the details. */
export const FOLDER_FIRST = 64;
export const FOLDER_PARALLEL = 32;
export const FOLDER_CHILD_MS = 1000;
export const FOLDER_REPLY_MS = 10_000;
export const FOLDER_SEARCH = { depth: 8, results: 200, ms: 10_000 } as const;

export const folderListing = z.strictObject({
  path,
  parent: z.nullable(path),
  home: path,
  roots: z.array(path).check(z.maxLength(64)),
  entries: z.array(folderEntry).check(z.maxLength(FOLDER_LIST_MAX)),
  truncated: z.boolean(),
});
export type FolderListing = z.infer<typeof folderListing>;
export const folderError = z.enum([
  'offline',
  'denied',
  'not-found',
  'not-a-folder',
  'blocked',
  'timeout',
]);
export type FolderError = z.infer<typeof folderError>;
export type FolderReply<T, E extends string = FolderError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export const folderRequests = {
  list: z.strictObject({ path: z.nullable(path), hidden: z.boolean() }),
  recent: z.strictObject({}),
  details: z.strictObject({ paths: z.array(path).check(z.maxLength(64)) }),
  search: z.strictObject({
    id: z.uuid(),
    under: path,
    text: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    hidden: z.boolean(),
  }),
  cancelSearch: z.strictObject({ id: z.uuid() }),
  create: z.strictObject({
    parent: path,
    name: z.string().check(z.minLength(1), z.maxLength(255)),
  }),
} as const;
type Q<K extends keyof typeof folderRequests> = z.infer<(typeof folderRequests)[K]>;

/** The machine builds every path. A client never joins strings, so it needs no path rules of its own. */
export interface FolderCalls {
  /** `path` is what the person typed; the machine expands a leading `~`. Null means its home. */
  list(q: Q<'list'>): Promise<FolderReply<FolderListing>>;
  recent(): Promise<FolderReply<{ last: string | null; recent: string[] }>>;
  details(
    q: Q<'details'>,
  ): Promise<
    FolderReply<
      { path: string; access: FolderEntry['access']; branch: string | null; agents: number }[]
    >
  >;
  search(q: Q<'search'>): Promise<FolderReply<{ matches: FolderEntry[]; truncated: boolean }>>;
  cancelSearch(q: Q<'cancelSearch'>): Promise<void>;
  create(q: Q<'create'>): Promise<FolderReply<FolderEntry, FolderError | 'bad-name' | 'exists'>>;
}
