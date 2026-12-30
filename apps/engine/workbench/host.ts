import path from 'node:path';
import { withRemoteGitRequest } from '@conduit/git/git-exec';
import { OpenFileWatcher } from '@conduit/node-support/open-file-watcher';
import type { AccessCheck, Principal, RemoteAction } from '@conduit/protocol/network/access';
import type { FolderCalls } from '@conduit/protocol/network/folders';
import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { isInsideAnyRealRoot, isInsideAnyRoot } from '@conduit/workspace/path-guard';
import { placeOf, placesOf } from '@conduit/workspace/place';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { createTerminalAttachmentStore } from '@conduit/workspace/terminal-attachments';
import { deletingIn } from '@conduit/workspace/workbench/fs-mutations';
import type { UnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { z } from 'zod';
import type { SessionReader } from '../compose/module';
import type { PermissionPort } from '../conduit-mcp/permissions/permission-port';
import type { RequestService } from '../conduit-mcp/requests/request-service';
import { type Viewer, type Wanted, wantedFor } from '../mcp/viewers';
import { RpcFault } from '../transport/pipe';
import { createAsks } from './asks';
import { type AsksDeps, type AsksPart, createAsksPart } from './asks-part';
import { createAudience, sendInOrder } from './audience';
import { allowed, createConfigPart } from './config/config-part';
import type { createConfigService } from './config/config-service';
import type { LinksReplacedFile } from './config/links-replaced';
import { createDocuments } from './documents/window-documents';
import { createDocumentsPart } from './documents-part';
import { createFilesPart } from './files/files-part';
import { createIgnoredNames } from './files/ignored-names';
import { createFindPart, type FindPartDeps } from './find/find-part';
import { askerKey } from './find/find-terminals';
import { createFoldersPart } from './folders/folders-part';
import { createChanges } from './git/changes';
import { createLanguagesPart } from './languages-part';
import { createLibraryPart, type LibraryFor } from './library-part';
import { createLoadTimes, timedReach } from './load-times';
import { createLanguageServers } from './lsp/window-lsp';
import { createMarksPart, type MarkHandler } from './marks-part';
import type { Outgoing } from './outbox';
import { type ClientPart, type Outbound, parsed, typeOf } from './part';
import { createPermissionPart } from './permission-part';
import { createPersonMessagePart, type PersonMessageHandler } from './person-message-part';
import { openPreviewChannel } from './preview/channel';
import type { PreviewTokens } from './preview/confine';
import { createPreviewPart } from './preview/preview-part';
import {
  createLocalPins,
  createProjectPart,
  type LocalProject,
  type ProjectPart,
} from './project-part';
import { localReach, type Reach, remoteReach, secretsOf } from './reach';
import { createLocalProjectSearch } from './search/local-project-search';
import { createSessionEdits, type SessionEditsDeps } from './sessions/session-edits';
import { createSessionsPart, type SessionsDeps, viewsFor } from './sessions/sessions-part';
import { createStatePart } from './state-part';
import { createTimersPart, type TimersDeps } from './timers-part';
import { type ClientWindow, createWindowPart } from './window-part';

type LinkLog = NonNullable<Parameters<typeof createProjectPart>[0]['linkLog']>;

export interface HostDeps {
  localRepoPin?: import('./project-part').LocalPinStore;
  mayPaste?(session: string, who: Principal): boolean;
  attachments?: ReturnType<typeof createTerminalAttachmentStore>;
  access: AccessCheck | null;
  machine(): string | null;
  person(): Promise<string | null>;
  sessions: Pick<SessionReader, 'all' | 'roots' | 'space'>;
  shown: SessionsDeps['shown'];
  userData: string;
  folders(who: Principal | 'local', signal?: AbortSignal): FolderCalls;
  trash(path: string): Promise<void>;
  /** A folder of this session can be gone: its watch was lost. */
  suspect(session: string, folder: string): void;
  /** What a terminal here answers a program's colour and cell-size queries with. */
  terminalFacts?(session: string, facts: unknown): void;
  run?: SessionEditsDeps['run'];
  timers?: TimersDeps;
  editSession: SessionEditsDeps['editSession'];
  projectOfSpace: SessionEditsDeps['projectOfSpace'];
  answerAsk: AsksDeps['answerAsk'];
  askTargets: AsksDeps['askTargets'];
  moves: Pick<UnfinishedMoves, 'begin'>;
  tokens: PreviewTokens;
  mcpState: { read(): McpUiState; answer: RequestService['answerFromDevice'] } | null;
  /** Where an agent's work can be shown on other devices; without one, on none. */
  viewers?: { add(viewer: Viewer): ClientWindow };
  personMessage?: PersonMessageHandler;
  marks?: MarkHandler;
  /** What `find` searches of the terminals; without it, none. */
  terminals?: FindPartDeps['terminals'];
  permissions: PermissionPort;
  config: ReturnType<typeof createConfigService>;
  links: LinksReplacedFile;
  /** Null where this engine can't join a network. */
  library: LibraryFor | null;
  log: {
    info(scope: string, message: string, data: Record<string, unknown>): void;
    debug?: LinkLog['debug'];
    warn?: LinkLog['warn'];
  };
}
const factsMessage = z.object({ sessionId: z.string(), facts: z.unknown() });
const clearedMessage = z.object({ sessionId: z.string() });
export type Files = 'owner' | 'filtered';
/** One client's work on this machine. `files` is what access said about this very request; this computer gives none. */
export interface WorkbenchClient {
  post(message: unknown, files?: Files): Promise<void>;
  call(name: string, args: unknown[], files?: Files, outbound?: Outbound): Promise<unknown>;
  /** Settles once every message made so far has left. */
  sent(): Promise<void>;
  close(): void;
}

export function createHost(d: HostDeps) {
  const folderSearches = new Map<string, () => void>();
  const ignored = createIgnoredNames();
  const isSecret = secretsOf(d.userData);
  const sessionRoots = () => d.sessions.all().flatMap(d.sessions.roots);

  /** Another person's client has only the projects it may act in, also through a link from one it has. */
  function rootsOf(who: Principal, action: RemoteAction): string[] {
    const { access, sessions } = d;
    const machine = d.machine();
    if (!access || !machine) return [];
    const may = (session: string) =>
      access.decide(who, action, { kind: 'session', machine, session }).ok;
    return sessions.all().filter(may).flatMap(sessions.roots);
  }

  const loads = createLoadTimes(d.log);
  const documents = createDocuments();
  const languages = createLanguageServers(d);
  const changes = createChanges();
  const localSearch = createLocalProjectSearch();
  const projects = new Set<ProjectPart>();
  const timerParts = new Set<ReturnType<typeof createTimersPart>>();
  function timersChanged() {
    for (const part of timerParts) part.changed();
  }
  function timerFired(event: Parameters<ReturnType<typeof createTimersPart>['fired']>[0]) {
    for (const part of timerParts) part.fired(event);
  }
  const states = new Set<ReturnType<typeof createStatePart>>();
  function stateChanged() {
    for (const part of states) part.changed();
  }
  const pins = createLocalPins(d.localRepoPin);
  const askers = new Set<AsksPart>();
  const asks = createAsks((news) => {
    for (const one of askers) one.tell(news);
  });
  const asksChanged = () => {
    for (const one of askers) one.changed();
  };

  function rootsOfSession(who: Principal | 'local', session: string): string[] {
    const { access, sessions } = d;
    const machine = d.machine();
    const may =
      who === 'local' ||
      (machine && access?.decide(who, 'files.read', { kind: 'session', machine, session }).ok);
    return may ? sessions.roots(session) : [];
  }

  /** For the parts that keep a file open, or watch one, beyond the request that asked for it. */
  function mayFor(who: Principal | 'local', roots: (action: RemoteAction) => readonly string[]) {
    return (action: RemoteAction, file: string, session?: string): boolean => {
      const { access, sessions } = d;
      // Its person can open any file here. Changes are still held to the projects.
      if (who === 'local') {
        if (action !== 'files.write') return true;
        const near = roots(action);
        // A link in a project can lead out of it.
        return isInsideAnyRoot(file, near) && isInsideAnyRealRoot(file, near);
      }
      const machine = d.machine();
      if (!access || !machine) return false;
      if (action === 'machine.settings' || action === 'session.start')
        return access.decide(who, action, { kind: 'machine', id: machine }).ok;
      const mayIn = (rootsIn: (id: string) => readonly string[]) =>
        sessions.all().some((id) => {
          if (session !== undefined && id !== session) return false;
          if (!isInsideAnyRoot(file, rootsIn(id))) return false;
          const answer = access.decide(who, action, { kind: 'session', machine, session: id });
          return answer.ok && (answer.files === 'owner' || !isSecret(file));
        });
      // Also asked about a file's real place, which a project opened through a link has elsewhere.
      return mayIn(sessions.roots) || mayIn((id) => placesOf(sessions.roots(id)));
    };
  }

  /**
   * Whether an agent's work may be put in front of this person: they see the agent, someone who is
   * not the owner may also type to it, and each file is one they could open themselves.
   */
  function mayShow(
    who: Principal,
    allow: (action: RemoteAction, file: string) => boolean,
    { session, paths }: Wanted,
  ): boolean {
    const machine = d.machine();
    const { access } = d;
    if (!access || !machine) return false;
    const on = { kind: 'session', machine, session } as const;
    if (!access.decide(who, 'view', on).ok) return false;
    if (!allowed({ ...d, who }) && !access.decide(who, 'type', on).ok) return false;
    const home = d.sessions.roots(session)[0];
    // By name and by where it really is, as the read would be: a link can lead out.
    const opens = (file: string) => {
      const place = placeOf(file);
      return place !== null && allow('files.read', file) && allow('files.read', place);
    };
    return paths.every((file) => !!home && opens(path.resolve(home, file)));
  }

  function sync() {
    documents.sync();
    languages.sync();
  }
  let folders = '';
  /** Sessions change several times a second while agents work, and their folders hardly ever. */
  function sessionsChanged() {
    const now = JSON.stringify(d.sessions.all().map(d.sessions.roots));
    if (now === folders) return;
    folders = now;
    sync();
  }
  const projectsChanged = () => {
    for (const project of projects) project.changed();
  };
  const accessChanged = () => {
    for (const project of projects) project.accessChanged();
  };
  /** Who has cleared a terminal from elsewhere, also once they are gone. */
  const clearers = new Map<string, Principal>();
  /** A Clear mark goes when its person loses the agent, and stays while that can't be told. */
  function dropLostClears() {
    const machine = d.machine();
    if (!machine) return;
    for (const [asker, who] of clearers)
      d.terminals?.history.keepCleared(asker, (session) => {
        const answer = d.access?.decide(who, 'view', { kind: 'session', machine, session });
        return answer?.ok !== false || answer.error !== 'no_access';
      });
  }
  // The language servers listen to access themselves.
  const stops = [
    d.shown.onChanged(sessionsChanged),
    d.shown.onChanged(projectsChanged),
    d.access?.onChanged(documents.sync),
    d.access?.onChanged(accessChanged),
    d.access?.onChanged(dropLostClears),
    d.shown.onChanged(stateChanged),
    d.access?.onChanged(stateChanged),
    d.access?.onChanged(timersChanged),
    d.shown.onChanged(asksChanged),
    d.access?.onChanged(asksChanged),
  ];

  /** `remembered`: folders this computer's Desktop opened before, beside those of the sessions. */
  function open(
    who: Principal | 'local',
    send: (message: Outgoing, about?: HostToWebview, moves?: () => boolean) => Promise<void>,
    remembered: () => readonly string[] = () => [],
    desktop?: LocalProject,
  ): WorkbenchClient {
    const ended = new AbortController();

    const rootsFor = (action: RemoteAction) => () =>
      who === 'local' ? [...sessionRoots(), ...remembered()] : rootsOf(who, action);
    const roots = rootsFor('files.read');
    const audience =
      who === 'local'
        ? { hears: async () => true, still: () => true }
        : createAudience({ ...d, who, roots, isSecret });
    const lost = ({ type }: Pick<HostToWebview, 'type'>) =>
      d.log.info('workbench', 'message lost', { type });
    const { emit: queue, later, sent } = sendInOrder(audience, send, ended.signal, lost);
    const emit = (message: HostToWebview) => queue(loads.answered(message));
    const reachFor = (action: RemoteAction, files: Files = 'filtered'): Reach =>
      who === 'local'
        ? localReach(rootsFor(action))
        : remoteReach({ roots: rootsFor(action), files, isSecret });

    const folders = d.folders(who, ended.signal);
    const scope = { who, roots, allow: mayFor(who, (action) => rootsFor(action)()), emit };
    const project = createProjectPart({
      ...(who === 'local' ? { desktop, pins, localSearch } : {}),
      ...scope,
      roots: (id) => (id === undefined ? roots() : rootsOfSession(who, id)),
      userData: d.userData,
      changes,
      views: () => (who === 'local' ? d.shown.read().sessions : viewsFor({ ...d, who })),
      later: (make, type, about) => later(make, () => lost({ type }), about),
      marked(repos) {
        for (const one of projects) one.tellMarks(repos);
      },
      reviewOwner: () => allowed({ ...d, who }),
      savedNotes(message) {
        for (const other of projects) if (other !== project) other.tellReviewNotes(message);
      },
      suspect: d.suspect,
      warn: (message) => d.log.info('files', message, {}),
      note: (what, counts) => d.log.info('index', what, counts),
      linkLog: {
        debug: (scope, msg, data) => d.log.debug?.(scope, msg, data),
        // Its data names a folder, and a guest's project may be behind it.
        warn: (scope, msg) => d.log.warn?.(scope, msg, {}),
      },
    });
    projects.add(project);
    const questions =
      who === 'local'
        ? null
        : createAsksPart({
            ...d,
            who,
            roots,
            isSecret,
            emit,
            pending: asks.pending,
            later: (make) => later(make, () => lost({ type: 'mcp:ask' })),
          });
    if (questions) askers.add(questions);
    const state =
      who === 'local' || !d.mcpState
        ? null
        : createStatePart({
            who,
            access: d.access,
            machine: d.machine,
            ...d.mcpState,
            reply: (make) => later(make, () => lost({ type: 'mcp:requestResult' })),
            pending: () => asks.pending().map((ask) => ask.callerSessionId),
            later: (make) => later(make, () => lost({ type: 'mcp:state' })),
          });
    let onScreen: ReadonlySet<string> = new Set();
    const window =
      who === 'local' || who.via !== 'client'
        ? undefined
        : d.viewers?.add({
            person: who.person,
            device: who.device,
            owner: () => allowed({ ...d, who }),
            may: (wanted) => !ended.signal.aborted && mayShow(who, scope.allow, wanted),
            shows: (session) => onScreen.has(session),
            send(message, refused) {
              later(
                () => {
                  if (mayShow(who, scope.allow, wantedFor(message))) return message;
                  refused();
                  return null;
                },
                () => lost(message),
              );
            },
          });
    async function pasteFiles(args: unknown[]) {
      const [session, files] = z
        .tuple([
          z.string(),
          z
            .array(z.object({ name: z.string(), base64: z.string() }))
            .min(1)
            .max(8),
        ])
        .parse(args);
      const store = d.attachments;
      const allowed = () =>
        who !== 'local' && !ended.signal.aborted && !!d.mayPaste?.(session, who);
      if (who === 'local' || !store || !allowed())
        throw new RpcFault('refused', 'Terminal input is unavailable');
      const batch = await store.stageFiles(
        { sessionId: session, machineId: who.device },
        files,
        allowed,
      );
      if (!allowed()) {
        await store.discard({ sessionId: session, machineId: who.device }, batch.batchId);
        throw new RpcFault('refused', 'Terminal input is unavailable');
      }
      return batch.paths;
    }
    const timers =
      who === 'local' || who.via !== 'client' || !d.timers
        ? null
        : createTimersPart({
            ...d.timers,
            ...d,
            who,
            emit,
            later: (make) => later(make, () => lost({ type: 'timer:state' })),
          });
    let panelsStarted = false;
    function startPanels() {
      if (panelsStarted || ended.signal.aborted) return;
      panelsStarted = true;
      if (state) {
        states.add(state);
        state.start();
      }
      if (timers) {
        timerParts.add(timers);
        timers.changed();
      }
    }
    const terminals: ClientPart = {
      post(message) {
        if (typeOf(message) === 'term:cleared') {
          const { sessionId } = parsed(clearedMessage, message);
          const asker = askerKey(who === 'local', who === 'local' ? undefined : who.person);
          if (who !== 'local' && who.via === 'client') clearers.set(asker, who);
          return (async () => d.terminals?.history.cleared(sessionId, asker))();
        }
        if (typeOf(message) !== 'term:facts') return null;
        const { sessionId, facts } = parsed(factsMessage, message);
        return (async () => d.terminalFacts?.(sessionId, facts))();
      },
      call: () => null,
      close() {},
    };
    const find = createFindPart({
      scope: {
        ...scope,
        owner: who === 'local',
        roots: (id) => (id === undefined ? roots() : rootsOfSession(who, id)),
      },
      sessions: () => (who === 'local' ? d.shown.read().sessions : viewsFor({ ...d, who })),
      may(action, session) {
        if (who === 'local') return true;
        const machine = d.machine();
        const on = machine ? ({ kind: 'session', machine, session } as const) : null;
        return !!on && !!d.access?.decide(who, action, on).ok;
      },
      sources: () => project.sources(),
      local: who === 'local',
      folderSearches,
      terminals: d.terminals,
      person: who === 'local' ? undefined : who.person,
      warn: (message) => d.log.info('find', message, {}),
    });
    const parts: ClientPart[] = [
      // First, to see which agents are on screen before the part that takes that message.
      createWindowPart(window, (ids) => {
        onScreen = ids;
      }),
      ...(state ? [state.part] : []),
      createFilesPart({
        roots: rootsFor('files.write'),
        emit,
        trash: d.trash,
        moves: d.moves,
        deleting: deletingIn(d.userData),
        ignored:
          who === 'local'
            ? ignored
            : createIgnoredNames({
                owner: false,
                roots,
                allow: () => !ended.signal.aborted,
                emit,
              }),
        watch: watchOpenFiles,
        done: (op, ok, code) =>
          d.log.info('files', 'file operation', { op, ok, ...(code && { code }) }),
      }),
      createFoldersPart(folders),
      terminals,
      createPermissionPart({ ...d, who, emit }),
      createConfigPart({ ...d, who, emit }),
      createPersonMessagePart(who, d.personMessage, emit),
      createMarksPart(who, () => allowed({ ...d, who }), d.marks, emit),
      createSessionEdits({ ...d, who, emit }),
      ...(timers ? [timers.part] : []),
      createDocumentsPart(documents.open(scope, who === 'local' ? sessionRoots : roots)),
      createLanguagesPart(languages.open(scope)),
      createLibraryPart(d.library, who, folders),
      createPreviewPart({ tokens: d.tokens, roots: rootsFor('files.read'), emit }),
      find,
      ...(who === 'local' || !questions
        ? []
        : [
            createSessionsPart({
              ...d,
              who,
              asked: questions.again,
              project,
              later: (make, moves) => later(make, () => lost({ type: 'state' }), undefined, moves),
            }),
            questions.part,
          ]),
      // After the list of sessions, which takes the same message from another device.
      project,
    ];

    const request = <T>(run: () => T) => (who === 'local' ? run() : withRemoteGitRequest(run));
    function ask<T>(request: (part: ClientPart) => Promise<T> | null): Promise<T> {
      if (ended.signal.aborted) throw new RpcFault('not_found', 'This window is closed');
      for (const part of parts) {
        const answer = request(part);
        if (answer) return answer;
      }
      throw new RpcFault('invalid', 'Unknown workbench request');
    }

    return {
      post: async (message, files) =>
        request(() => {
          // Opening an agent needs the session state before the panel snapshots.
          if (typeOf(message) !== 'visible') startPanels();
          const reach = timedReach(reachFor('files.read', files));
          const posted = loads.request(message, () => ask((part) => part.post(message, reach)));
          startPanels();
          return posted;
        }),
      call: async (name, args, files, outbound) =>
        request(() => {
          startPanels();
          return name === 'pasteFiles'
            ? pasteFiles(args)
            : ask((part) =>
                part.call(
                  name,
                  args,
                  reachFor(name === 'readTree' ? 'files.read' : 'files.write', files),
                  reachFor('files.read', files),
                  outbound,
                ),
              );
        }),
      sent,
      close() {
        ended.abort();
        if (timers) timerParts.delete(timers);
        if (state) {
          states.delete(state);
          state.close();
        }
        if (questions) askers.delete(questions);
        projects.delete(project);
        for (const part of parts) part.close();
      },
    };
  }

  /** A page this person looks at on another device. */
  function openPreview(
    channel: { name: string; send(text: string): Promise<void> },
    who: Principal,
  ) {
    const roots = () => rootsOf(who, 'files.read');
    const reach = (files: Files) => remoteReach({ roots, files, isSecret });
    return openPreviewChannel({ tokens: d.tokens, roots, reach }, channel);
  }
  return {
    open,
    openPreview,
    sessionRoots,
    stateChanged,
    timersChanged,
    timerFired,
    asks,
    /** The folders that Desktop remembers changed. */
    foldersChanged: sync,
    close() {
      for (const stop of stops) stop?.();
      loads.close();
      documents.close();
      languages.close();
      d.terminals?.search.close();
    },
  };
}

/** Each client has a watcher of its own, so closing it can't stop another's. */
function watchOpenFiles(changed: (path: string) => void) {
  const watcher = new OpenFileWatcher(changed);
  return {
    set: (paths: readonly string[]) => watcher.setWindowPaths(0, paths),
    close: () => watcher.stop(),
  };
}
