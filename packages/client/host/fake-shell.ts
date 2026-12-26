import { formatCommandLine } from '@conduit/workspace/command-line';
import { emptyPolicyUi } from '@conduit/workspace/conduit-mcp/ui-types';
import {
  type ContentSearchDeps,
  type Dirent,
  searchContent,
} from '@conduit/workspace/content-search';
import { launchArgsFor } from '@conduit/workspace/launch-args';
import type { DirEntryDTO, HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { applyNotePatch, type ReviewNote } from '@conduit/workspace/review-notes';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import {
  buildSchedule,
  renew as renewSchedule,
  type TimedMessage,
} from '@conduit/workspace/timed-messages';
import type { FsMutationRequest, MutationResult } from '@conduit/workspace/workbench/fs-mutations';
import {
  mockAgents,
  changes as mockChanges,
  mockDiffFor,
  mockDir,
  mockFileText,
  mockMarkdown,
  mockProjects,
  mockRepos,
  mockSearch,
  mockSearchCorpus,
  mockSessions,
} from '../mock';

/**
 * Stands in for the host when the page is opened without one, so the app can be worked on and
 * photographed. It never runs inside the app.
 */
export function createFakeShell(emit: (message: HostToWebview) => void) {
  const lineBuf = new Map<string, string>();
  // Alternates each manual `updateCheck` between up-to-date and a full update flow so both
  // outcomes are demonstrable. Starts up-to-date (the common real case).
  let mockUpdateFlips = 0;
  // Preview-only directory store for Explorer file-tree mutations (L2): absolute dir path →
  // its entries. Seeded lazily from `mockDir`; create/rename/delete mutate this map so the
  // inline-edit UX round-trips without a real fs.
  const mockDirs = new Map<string, DirEntryDTO[]>();
  const dirOf = (p: string) => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
  const nameOf = (p: string) =>
    p
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? p;
  const sortDir = (e: DirEntryDTO[]) =>
    [...e].sort((a, b) =>
      a.kind !== b.kind
        ? a.kind === 'dir'
          ? -1
          : 1
        : a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );

  function mockDirEntries(p: string): DirEntryDTO[] {
    const existing = mockDirs.get(p);
    if (existing) return existing;
    const seeded = sortDir(mockDir.map((e) => ({ ...e })));
    mockDirs.set(p, seeded);
    return seeded;
  }

  /** In-memory analogue of packages/workspace/workbench/fs-mutations against the preview dir store. */
  function mutate(req: FsMutationRequest): MutationResult {
    const target = req.op === 'rename' ? req.to : req.path;
    const parent = dirOf(target);
    const entries = mockDirEntries(parent);
    if (req.op === 'createFile' || req.op === 'createDir') {
      const name = nameOf(target);
      if (entries.some((e) => e.name.toLowerCase() === name.toLowerCase())) {
        return { ok: false, error: 'A file or folder with that name already exists.' };
      }
      mockDirs.set(
        parent,
        sortDir([...entries, { name, kind: req.op === 'createDir' ? 'dir' : 'file' }]),
      );
      return { ok: true, path: target };
    }
    if (req.op === 'rename') {
      const fromName = nameOf(req.from);
      const toName = nameOf(req.to);
      const node = entries.find((e) => e.name === fromName);
      if (!node) return { ok: false, error: 'Source no longer exists.' };
      if (
        entries.some((e) => e.name.toLowerCase() === toName.toLowerCase() && e.name !== fromName)
      ) {
        return { ok: false, error: 'A file or folder with that name already exists.' };
      }
      mockDirs.set(
        parent,
        sortDir(entries.map((e) => (e.name === fromName ? { ...e, name: toName } : e))),
      );
      return { ok: true, path: req.to };
    }
    // remove / removePermanent
    const name = nameOf(target);
    mockDirs.set(
      parent,
      entries.filter((e) => e.name !== name),
    );
    return { ok: true, path: target };
  }

  // Flat ordered session list (global manual order), a mutable copy so the preview can drop
  // sessions on `kill` and re-emit, mirroring the host's kill → remove → re-broadcast.
  const allMockSessions = [...mockSessions];
  let mockOrder = allMockSessions.map((s) => s.id);

  function mockState() {
    const byId = new Map(allMockSessions.map((s) => [s.id, s]));
    const sessions = mockOrder
      .map((id) => byId.get(id))
      .filter((s): s is NonNullable<typeof s> => !!s);
    return {
      type: 'state' as const,
      agents: mockAgents,
      sessions,
      sessionsLoaded: true,
      projects: mockProjects,
      repos: mockRepos,
      launchers: mockAgents.map((a) => ({
        id: a.id,
        kind: a.id.startsWith('shell:') ? ('shell' as const) : ('config' as const),
        uses: 0,
      })),
      settings: DEFAULT_SETTINGS,
      about: {
        version: '0.1.0',
        author: 'Nima Karami',
        repoUrl: 'https://github.com/nima-karami/conduit',
        electronVersion: '42.x',
        nodeVersion: '22.x',
        chromeVersion: '130.x',
        isDev: false,
        e2e: false,
      },
      // Preview is a single fake window; a stable id so the move picker excludes "itself".
      windowId: 1,
    };
  }

  // Preview-only content-search deps: an in-memory fs over `mockSearchCorpus` so the bridge
  // runs the REAL pure search core (toggles work without a host). Tree derived from corpus paths.
  const MOCK_SEARCH_ROOT = 'G:/awby/projects/nextjs-portfolio';
  function mockContentSearchDeps(): ContentSearchDeps {
    const dirs = new Map<string, Map<string, 'dir' | 'file'>>();
    const ensure = (abs: string) => {
      let m = dirs.get(abs);
      if (!m) {
        m = new Map();
        dirs.set(abs, m);
      }
      return m;
    };
    ensure(MOCK_SEARCH_ROOT);
    for (const rel of Object.keys(mockSearchCorpus)) {
      const parts = rel.split('/');
      let cur = MOCK_SEARCH_ROOT;
      for (let i = 0; i < parts.length; i++) {
        const name = parts[i];
        const isFile = i === parts.length - 1;
        ensure(cur).set(name, isFile ? 'file' : 'dir');
        cur = `${cur}/${name}`;
      }
    }
    const dirent = (name: string, kind: 'dir' | 'file'): Dirent => ({
      name,
      isDirectory: () => kind === 'dir',
      isFile: () => kind === 'file',
    });
    return {
      readdir: (p) => {
        const m = dirs.get(p.replace(/\/+$/, ''));
        if (!m) throw new Error(`ENOENT ${p}`);
        return [...m.entries()].map(([name, kind]) => dirent(name, kind));
      },
      readFile: (p) => {
        const rel = p.replace(`${MOCK_SEARCH_ROOT}/`, '');
        const content = mockSearchCorpus[rel];
        if (content === undefined) throw new Error(`ENOENT ${p}`);
        const bytes = [...new TextEncoder().encode(content)] as number[] & {
          toString(enc: 'utf8'): string;
        };
        bytes.toString = ((enc: string) =>
          enc === 'utf8' ? content : '') as typeof bytes.toString;
        return bytes;
      },
      now: () => Date.now(),
    };
  }

  // Preview-only note store: the browser shell has no host, and a Review with permanently disabled
  // note controls would misrepresent the surface (see the fake-shell note in CLAUDE.md).
  const previewNotesByRoot = new Map<string, ReviewNote[]>();
  const previewNotes = (root: string): ReviewNote[] => previewNotesByRoot.get(root) ?? [];

  // Preview-only schedule store: the browser shell has no host, and a dialog whose Arm button
  // did nothing would misrepresent the surface (see the fake-shell note in CLAUDE.md).
  const previewSchedules: TimedMessage[] = [];
  const emitTimerState = () =>
    setTimeout(
      () => emit({ type: 'timer:state', schedules: [...previewSchedules], offer: null }),
      15,
    );

  function post(msg: WebviewToHost) {
    if (msg.type === 'ready') {
      setTimeout(() => {
        emit(mockState());
        emit({ type: 'server:state', state: { state: 'connected' } });
        // Opens the mark controls' load gate in the preview shell (§4: they stay disabled until the
        // first review:marks arrives).
        emit({ type: 'review:marks', repos: [] });
        emit({ type: 'timer:state', schedules: [], offer: null });
        // The preview has no agents, so messaging is on and empty: the Messages tab's first run.
        emit({
          type: 'mcp:state',
          state: {
            enabled: true,
            storeError: null,
            native: {},
            loading: false,
            sessions: {},
            threads: [],
            attention: [],
            youUnread: 0,
            youUrgent: 0,
            youUnreadByThread: [],
            switchable: [],
            notConnected: {},
            awaitingApproval: [],
            waitingAsks: 0,
            policy: emptyPolicyUi(),
            requests: {
              open: [],
              ended: [],
              presence: {
                state: 'here',
                since: new Date().toISOString(),
                until: null,
                lastAway: null,
              },
            },
          },
        });
      }, 20);
      return;
    }
    if (
      msg.type === 'server:retry' ||
      msg.type === 'server:restartService' ||
      msg.type === 'server:stopAllAndContinue' ||
      msg.type === 'server:restartAgentsToUpdate'
    ) {
      emit({ type: 'server:state', state: { state: 'connected' } });
      return;
    }
    if (
      msg.type === 'session:retryLaunch' ||
      msg.type === 'session:resolveConversationResume' ||
      msg.type === 'session:discardLaunch' ||
      msg.type === 'app:quitAndStopAgents'
    )
      return;
    if (msg.type === 'mcp:thread:get') {
      setTimeout(() => emit({ type: 'mcp:thread', requestId: msg.requestId, thread: null }), 5);
      return;
    }
    if (msg.type === 'mcp:compose') {
      setTimeout(
        () =>
          emit({
            type: 'mcp:sent',
            requestId: msg.requestId,
            result: {
              ok: true,
              value: {
                message_id: 'm_preview',
                thread_id: msg.threadId ?? 't_preview',
                recipients: msg.to.map((handle) => ({ handle, status: 'queued' as const })),
              },
            },
          }),
        5,
      );
      return;
    }
    if (msg.type === 'mcp:attachment:get') {
      setTimeout(
        () =>
          emit({
            type: 'mcp:attachment',
            requestId: msg.requestId,
            result: { ok: false, error: 'not_found' },
          }),
        5,
      );
      return;
    }
    if (msg.type === 'searchFiles') {
      setTimeout(() => emit({ type: 'searchResults', root: msg.root, results: mockSearch }), 15);
      return;
    }
    if (msg.type === 'contentSearch') {
      const r = searchContent(MOCK_SEARCH_ROOT, msg.query, mockContentSearchDeps());
      setTimeout(
        () =>
          emit({
            type: 'contentSearchResults',
            requestId: msg.requestId,
            root: msg.root,
            results: r.files,
            truncated: r.truncated,
            error: r.error,
          }),
        15,
      );
      return;
    }
    if (msg.type === 'indexProject') {
      setTimeout(
        () =>
          emit({
            type: 'projectFiles',
            root: msg.root,
            files: [],
            seq: 0,
            total: 0,
            done: true,
            skipped: 0,
            capped: 0,
          }),
        15,
      );
      return;
    }
    if (
      msg.type === 'updateSettings' ||
      msg.type === 'updateServerSettings' ||
      msg.type === 'term:facts' ||
      msg.type === 'revealInExplorer' ||
      msg.type === 'openExternalPath' ||
      msg.type === 'openWith' ||
      msg.type === 'duplicate' ||
      msg.type === 'log' ||
      msg.type === 'revealLogs' ||
      msg.type === 'win:new' ||
      msg.type === 'session:move' ||
      msg.type === 'session:dragEnd'
    ) {
      return; // no-op in preview
    }
    if (msg.type === 'getReleaseNotes') {
      emit({ type: 'releaseNotes', version: '0.1.0', notes: null, showToast: false });
      return;
    }
    if (msg.type === 'releaseNotesShown') return;
    if (msg.type === 'updateRelaunch') {
      return; // no-op in preview (the real host quits and installs)
    }
    if (msg.type === 'updateCheck') {
      // Preview analogue of the host's auto-update lifecycle (apps/desktop/main/updater.ts), which only
      // runs in a packaged build. Alternates per check between up-to-date and a full
      // checking → available → downloading → ready flow so both outcomes are visible.
      const flip = mockUpdateFlips++;
      emit({ type: 'updateStatus', status: 'checking' });
      if (flip % 2 === 0) {
        setTimeout(() => emit({ type: 'updateStatus', status: 'up-to-date' }), 700);
        return;
      }
      const v = '0.2.0';
      setTimeout(() => {
        emit({ type: 'updateStatus', status: 'available', version: v });
        let pct = 0;
        const tick = setInterval(() => {
          pct += 20;
          if (pct >= 100) {
            clearInterval(tick);
            emit({ type: 'updateStatus', status: 'ready', version: v });
          } else {
            emit({ type: 'updateStatus', status: 'downloading', version: v, percent: pct });
          }
        }, 500);
      }, 700);
      return;
    }
    if (msg.type === 'kill') {
      // Closing every session emits an empty list so the app falls back to the start state (J3).
      const i = allMockSessions.findIndex((s) => s.id === msg.id);
      if (i >= 0) allMockSessions.splice(i, 1);
      mockOrder = mockOrder.filter((id) => id !== msg.id);
      setTimeout(() => emit(mockState()), 10);
      return;
    }
    if (msg.type === 'openRepo') {
      // Append a running session for the repo.
      const id = `sess-${Date.now().toString(36)}`;
      // Mirror the host's SessionManager.create default: folder basename only, no suffix.
      const name =
        msg.path
          .replace(/[\\/]+$/, '')
          .split(/[\\/]/)
          .pop() || msg.path;
      const ts = Date.now();
      allMockSessions.push({
        id,
        name,
        agentId: msg.agentId,
        home: msg.path,
        roots: msg.roots ?? [],
        ...(msg.projectId ? { projectId: msg.projectId } : {}),
        status: 'running',
        createdAt: ts,
        lastActiveAt: ts,
      });
      mockOrder = [...mockOrder, id];
      const { requestId } = msg;
      setTimeout(() => {
        emit(mockState());
        if (requestId !== undefined) {
          emit({ type: 'openRepo:result', requestId, sessionId: id, droppedRoots: [] });
        }
      }, 10);
      return;
    }
    if (msg.type === 'folder:pick') {
      const { requestId } = msg;
      setTimeout(() => emit({ type: 'folder:picked', requestId, path: null }), 10);
      return;
    }
    if (msg.type === 'session:locateFolder') {
      const { requestId } = msg;
      setTimeout(
        () => emit({ type: 'session:locateResult', requestId, ok: false, reason: 'cancelled' }),
        10,
      );
      return;
    }
    if (msg.type === 'folder:probe') {
      const { requestId } = msg;
      const results = msg.paths.map((path) => ({ path, exists: true }));
      setTimeout(() => emit({ type: 'folder:probeResult', requestId, results }), 10);
      return;
    }
    if (msg.type === 'launch:preview') {
      const { requestId, home } = msg;
      const def = mockAgents.find((a) => a.id === msg.agentId) ?? mockAgents[0];
      const { args, skippedAddDirRoots } = launchArgsFor(def, msg.roots, {
        platform: 'win32',
        resolvedCommand: def.command,
      });
      const spec = { command: def.command, args };
      setTimeout(
        () =>
          emit({
            type: 'launch:previewResult',
            requestId,
            cwd: home,
            ...spec,
            display: formatCommandLine(spec, 'win32'),
            skippedAddDirRoots,
          }),
        10,
      );
      return;
    }
    if (msg.type === 'launcher:addCustom') {
      const { requestId } = msg;
      setTimeout(
        () => emit({ type: 'launcher:added', requestId, error: 'Not available in preview' }),
        10,
      );
      return;
    }
    if (msg.type === 'visible') {
      // The host answers every `visible` with a full repoDelta per id; the first repo carries the
      // mock change list.
      for (const id of msg.ids) {
        const session = allMockSessions.find((s) => s.id === id);
        if (!session) continue;
        const repos = session.repos?.length ? session.repos.map((r) => r.root) : [session.home];
        setTimeout(
          () =>
            emit({
              type: 'repoDelta',
              sessionId: id,
              full: true,
              repos: Object.fromEntries(
                repos.map((root, i) => [
                  root,
                  { changes: i === 0 ? mockChanges : [], lines: true, refreshedAt: Date.now() },
                ]),
              ),
            }),
          20,
        );
      }
      return;
    }
    if (msg.type === 'reorderSessions') {
      const known = msg.order.filter((id) => mockOrder.includes(id));
      mockOrder = [...known, ...mockOrder.filter((id) => !known.includes(id))];
      setTimeout(() => emit(mockState()), 10);
      return;
    }
    if (msg.type === 'readDir') {
      setTimeout(
        () => emit({ type: 'dirEntries', path: msg.path, entries: mockDirEntries(msg.path) }),
        15,
      );
      return;
    }
    if (msg.type === 'readFile') {
      const isMd = msg.path.endsWith('.md');
      setTimeout(
        () =>
          emit({
            type: 'fileContent',
            doc: {
              path: msg.path,
              content: isMd ? mockMarkdown : mockFileText,
              language: isMd ? 'markdown' : 'typescript',
              truncated: false,
              binary: false,
            },
          }),
        15,
      );
      return;
    }
    if (msg.type === 'md:image') {
      // Preview has no host filesystem, so a local markdown image can't be served — reply with an
      // error so MarkdownImage shows its broken-image affordance instead of loading forever.
      setTimeout(
        () =>
          emit({
            type: 'md:imageResult',
            requestId: msg.requestId,
            error: 'No host: images unavailable in the browser preview.',
          }),
        15,
      );
      return;
    }
    if (msg.type === 'git:blame') {
      // Preview (no host git): reply with no blame lines so the lens simply shows nothing, instead
      // of the toggle silently no-op'ing with a request that never gets an answer.
      setTimeout(
        () =>
          emit({ type: 'git:blameResult', sessionId: msg.sessionId, path: msg.path, lines: [] }),
        15,
      );
      return;
    }
    if (msg.type === 'git:resolveRange') {
      // Preview (no host git): every quick-pick is unresolvable, so the picker shows only the rows
      // it can build itself instead of waiting on a reply that never comes.
      setTimeout(
        () =>
          emit({
            type: 'git:resolveRangeResult',
            sessionId: msg.sessionId,
            preset: msg.preset,
            requestId: msg.requestId,
            error: 'No repository',
          }),
        15,
      );
      return;
    }
    if (msg.type === 'review:setMark') {
      // Preview (no host store): echo the write back so the checkbox still answers the click.
      setTimeout(() => emit({ type: 'review:marks', repos: [{ root: msg.root, marks: [] }] }), 15);
      return;
    }
    if (msg.type === 'review:loadNotes') {
      setTimeout(
        () => emit({ type: 'review:notes', root: msg.root, notes: previewNotes(msg.root) }),
        15,
      );
      return;
    }
    if (msg.type === 'review:setNotes') {
      const next = applyNotePatch(previewNotes(msg.root), msg.patch);
      previewNotesByRoot.set(msg.root, next);
      setTimeout(() => emit({ type: 'review:notes', root: msg.root, notes: next }), 15);
      return;
    }
    if (msg.type === 'timer:set') {
      const built = buildSchedule(msg.schedule, Date.now(), { id: msg.schedule.id });
      if (!built.ok) {
        setTimeout(() => emit({ type: 'timer:error', message: built.error }), 15);
        return;
      }
      const i = previewSchedules.findIndex((s) => s.id === built.schedule.id);
      if (i >= 0) previewSchedules[i] = built.schedule;
      else previewSchedules.push(built.schedule);
      emitTimerState();
      return;
    }
    if (msg.type === 'timer:setSessionAutoResume') {
      const session = allMockSessions.find((s) => s.id === msg.sessionId);
      if (session) {
        session.autoResume = msg.mode;
        emit(mockState());
      }
      return;
    }
    if (msg.type === 'timer:cancel') {
      const i = previewSchedules.findIndex((s) => s.id === msg.id);
      if (i >= 0) previewSchedules.splice(i, 1);
      emitTimerState();
      return;
    }
    if (msg.type === 'timer:renew') {
      const i = previewSchedules.findIndex((s) => s.id === msg.id);
      const next = i >= 0 ? renewSchedule(previewSchedules[i], Date.now()) : null;
      if (next) previewSchedules[i] = next;
      emitTimerState();
      return;
    }
    if (
      msg.type === 'timer:sendNow' ||
      msg.type === 'timer:sendOnce' ||
      msg.type === 'timer:offer' ||
      msg.type === 'timer:test'
    ) {
      // No PTY in the preview shell, so there is nothing to deliver into and no detector running.
      emitTimerState();
      return;
    }
    if (msg.type === 'git:headBlob') {
      // Preview (no host git): answer with notRepo so the editor settles on `none` — no markers,
      // no error — instead of sitting in `loading` forever.
      setTimeout(
        () =>
          emit({
            type: 'git:headBlobResult',
            requestId: msg.requestId,
            path: msg.path,
            headSha: null,
            text: null,
            reason: 'notRepo',
          }),
        15,
      );
      return;
    }
    if (msg.type === 'git:history') {
      // Preview (no host): reply with an empty history so the graph view shows its neutral
      // "no history" state instead of spinning forever. The real graph needs a git repo.
      setTimeout(
        () =>
          emit({
            type: 'git:historyResult',
            sessionId: msg.sessionId,
            commits: [],
            layout: { rows: [], edges: [], laneCount: 0 },
            hasMore: false,
            state: 'empty',
          }),
        15,
      );
      return;
    }
    if (msg.type === 'git:commitDiff') {
      // Preview (no host git): answer through the error channel so the Review pane shows its
      // error state + Retry instead of loading forever — mirrors git:history above.
      setTimeout(
        () =>
          emit({
            type: 'git:commitDiffResult',
            sessionId: msg.sessionId,
            sha: msg.sha,
            files: [],
            error: 'Commit diffs need a real repository (preview shell)',
            requestId: msg.requestId,
            ...(msg.root ? { root: msg.root } : {}),
          }),
        15,
      );
      return;
    }
    if (msg.type === 'readDiff') {
      const { head, work } = mockDiffFor(msg.path, msg);
      setTimeout(
        () =>
          emit({
            type: 'fileDiff',
            doc: { path: msg.path, head, work, binary: false },
            // Echoed like the host does, or a scoped Review's cache lookup would never hit.
            ...(msg.base ? { base: msg.base } : {}),
            ...(msg.side ? { side: msg.side } : {}),
          }),
        15,
      );
      return;
    }
    if (msg.type === 'term:start') {
      const id = msg.sessionId;
      lineBuf.set(id, '');
      setTimeout(() => {
        emit({
          type: 'term:data',
          sessionId: id,
          data:
            '\x1b[38;5;209m✷ Claude Code\x1b[0m \x1b[2m(preview — fake shell)\x1b[0m\r\n' +
            '\x1b[2mType something and press Enter. In the app this is a real PTY.\x1b[0m\r\n\r\n' +
            '\x1b[38;5;209m❯\x1b[0m ',
        });
      }, 60);
    } else if (msg.type === 'term:input') {
      const id = msg.sessionId;
      const ch = msg.data;
      if (ch === '\r') {
        const cmd = (lineBuf.get(id) ?? '').trim();
        lineBuf.set(id, '');
        const out = cmd ? `\r\n\x1b[2myou typed:\x1b[0m ${cmd}\r\n` : '\r\n';
        emit({ type: 'term:data', sessionId: id, data: `${out}\x1b[38;5;209m❯\x1b[0m ` });
      } else if (ch === '\x7f') {
        const cur = lineBuf.get(id) ?? '';
        lineBuf.set(id, cur.slice(0, -1));
        emit({ type: 'term:data', sessionId: id, data: '\b \b' });
      } else {
        lineBuf.set(id, (lineBuf.get(id) ?? '') + ch);
        emit({ type: 'term:data', sessionId: id, data: ch });
      }
    }
  }

  return { post, mutate };
}
