import type { Principal, RemoteAction } from '@conduit/protocol/network/access';
import type { FolderCalls } from '@conduit/protocol/network/folders';
import type { WriteOptions, WriteResult } from '../files/path-guard';
import type { LspCallType, LspMessage, LspResult } from '../lsp/lsp-protocol';
import type { HostToWebview, WebviewToHost } from '../protocol';
import type { DndOpts, DndResult } from '../workbench/fs-dnd';
import type { FsMutationRequest, MutationResult } from '../workbench/fs-mutations';
import type { GitActionRequest, GitActionResult } from '../workbench/git-actions';
import type { ReadFileChunk } from './download';
import type { FindCalls } from './find';
import type { LibraryCopyCalls, LibraryMachineCalls } from './library-machine';
import type { LinksReplacedCalls } from './links-replaced';
import type { ConfigOp, ConfigReply } from './machine-config';
import type { PermissionCalls } from './machine-permissions';
import type { MachineCalls } from './machine-settings';
import type { ReadTreeRequest, ReadTreeResult } from './read-tree';
import type { UploadPart, UploadResult } from './upload';

/** Today's request and reply bridge functions that work on a machine's files. */
export interface HostCalls extends PermissionCalls, FindCalls {
  writeFile(path: string, content: string, options?: WriteOptions): Promise<WriteResult>;
  gitAction(request: GitActionRequest): Promise<GitActionResult>;
  lsp(message: LspMessage): Promise<LspResult<LspCallType>>;
  fsMutate(request: FsMutationRequest): Promise<MutationResult>;
  fsMove(from: string, to: string, options?: DndOpts): Promise<DndResult>;
  fsCopy(from: string, to: string, options?: DndOpts): Promise<DndResult>;
  readFileChunk: ReadFileChunk;
  readTree(request: ReadTreeRequest): Promise<ReadTreeResult>;
  upload(part: UploadPart): Promise<UploadResult>;
  /** Puts pasted files where the session's agent can read them and returns their paths. */
  pasteFiles(session: string, files: { name: string; base64: string }[]): Promise<string[]>;
  previewOrigin(root: string): Promise<{ origin: string; token: string }>;
  folders: FolderCalls;
  machine: MachineCalls;
  library: LibraryMachineCalls;
  /** This machine's settings, for its owner's own clients only. Never for an agent or another person. */
  config(op: ConfigOp): Promise<ConfigReply>;
  linksReplaced: LinksReplacedCalls;
}
export * from './library-machine';
/** Calls only this computer's own Desktop can make. They have no call rule, so nothing relayed gets through. */
export type LocalCallName = `library.${keyof LibraryCopyCalls}`;
export type HostCallName =
  | `library.${keyof LibraryMachineCalls}`
  | Exclude<keyof HostCalls, 'folders' | 'lsp' | 'machine' | 'library' | 'linksReplaced'>
  | `linksReplaced.${keyof LinksReplacedCalls}`
  | LspCallType
  | `folders.${keyof FolderCalls}`
  | `machine.${keyof MachineCalls}`;

/** One client's window onto this engine: its own subscriptions, access and limits. */
export interface ClientSession {
  post(message: WebviewToHost): void;
  readonly calls: HostCalls;
  close(): void;
}
export interface WorkbenchHost {
  /** `local` is this computer's own Desktop, which asks nobody. */
  open(who: Principal | 'local', emit: (message: HostToWebview) => void): ClientSession;
}

/** What the client needs from whatever it runs in. Everything a browser lacks is a false here. */
export interface ShellCapabilities {
  tray: boolean;
  globalShortcut: boolean;
  systemPicker: boolean;
  webTabs: boolean;
  startWithComputer: boolean;
  windowControls: boolean;
  nativeDrag: boolean;
}
export interface HostTransport {
  post(message: WebviewToHost): void;
  /** `machine` is where the message came from, null for this computer. Never taken from the message itself. */
  subscribe(listener: (message: HostToWebview, machine: string | null) => void): () => void;
  /** Null means this computer. */
  calls(machine: string | null): HostCalls;
  readonly shell: ShellCapabilities;
}

/**
 * - `session`: an id on its machine. `path`: absolute on its machine.
 * - `space`: the Cloud's id, the same on every machine, so the router never adds a machine to it.
 * - `relative`: a path inside the root the same message names.
 * - `lookup`: an id of something that belongs to a session; the handler finds the session and asks about that.
 * - `nested`: ids sit deeper; the router and the engine each handle this message by name.
 * - `text`: named like an id or a path, but not one.
 * - `address`: a session that may be on another machine than the rest of the message.
 */
export type FieldKind =
  | 'session'
  | 'address'
  | 'space'
  | 'path'
  | 'relative'
  | 'lookup'
  | 'nested'
  | 'text';

type Keys<M> = M extends unknown ? keyof M : never;
type NamedLikeAnId =
  | 'sessionId'
  | 'sessionIds'
  | 'parentId'
  | 'callerSessionId'
  | 'projectId'
  | 'path'
  | 'paths'
  | 'root'
  | 'roots'
  | 'repoRoot'
  | 'home'
  | 'cwd'
  | 'from'
  | 'to'
  | 'fromFile'
  | 'folders'
  | 'files'
  | 'repos'
  | 'sessions'
  | 'projects'
  | 'externalTreeParentIds'
  | 'removed'
  | 'trusted'
  | 'prompt'
  | 'brief'
  | 'gains'
  | 'rules'
  | 'confirmedGains'
  | 'confirmedRules'
  | 'entry';
/** Leaving out a field that is named like an id or a path doesn't compile. */
type Fields<M> = { readonly [K in Keys<M> & NamedLikeAnId]: FieldKind } & {
  readonly [K in Keys<M>]?: FieldKind;
};

export type HostRule<M> =
  /** Handled where the client runs; an engine refuses it from anyone but its own Desktop. */
  | { readonly owner: 'shell' }
  /** Belongs to the links this build removes. Refused from a remote client, deleted in slice L1. */
  | { readonly owner: 'removed' }
  | {
      readonly owner: 'engine';
      readonly action: RemoteAction;
      /** `fields`: every id and path named below. `machine`: access to the machine itself. */
      readonly on: 'fields' | 'machine';
      readonly fields: Fields<M>;
    };
export type HostRules = {
  readonly [T in WebviewToHost['type']]: HostRule<Extract<WebviewToHost, { type: T }>>;
};
export type CallRules = {
  readonly [T in HostCallName]: { action: RemoteAction; on: 'fields' | 'machine' };
};

export type EmitRule<M> = {
  /**
   * Which remote clients may get it. `subject`: whoever may view what its fields name. `reply`: only the client that
   * asked. `filtered`: rebuilt for each client from what it may see. `owner`: the machine's owner. `shell`: never sent.
   */
  /** `window`: only to the one window chosen to show it, see the engine's mcp/viewers.ts. */
  readonly to: 'subject' | 'reply' | 'filtered' | 'owner' | 'window' | 'shell' | 'removed';
  readonly fields: Fields<M>;
};
export type EmitRules = {
  readonly [T in HostToWebview['type']]: EmitRule<Extract<HostToWebview, { type: T }>>;
};
