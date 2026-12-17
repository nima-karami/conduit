import path from 'node:path';
import {
  type Capabilities,
  DRIVE_ATTACHMENTS_MIN_MINOR,
  type LinkFrame,
  type LinkState,
  SIZE_OWNER_MIN_MINOR,
} from '../../src/contracts/link-protocol';
import type { SizeReport } from '../../src/contracts/terminal-size';
import type { LinkChannel } from '../../src/network/link-channel';
import {
  decodeTerminalImages,
  type StagedTerminalImages,
  type TerminalImage,
} from '../../src/terminal-attachments';
import { RpcFault } from '../transport/pipe';
import type { AuditSink } from './audit-log';

// Drive: a person at another machine's GUI types into, resizes, opens and closes my sessions
// (spec §4.1; plan Slice 8 and its handover rulings). It is remote execution, so the serving side
// re-checks my own record of the link on every frame and never trusts the peer's claims.

export type DriveFrame = Extract<
  LinkFrame,
  {
    t:
      | 'drive.input'
      | 'drive.resize'
      | 'drive.size'
      | 'drive.open'
      | 'drive.close'
      | 'drive.result'
      | 'drive.stage'
      | 'drive.staged'
      | 'drive.discard';
  }
>;

export interface DriveLink {
  machineId: string;
  trust?: 'own' | 'guest';
  transport: 'ssh' | 'tls';
  state: LinkState;
  /** My record of the link: what I let that machine do. */
  capabilities: Capabilities;
  /** Its record of the link: what it lets me do. */
  peerCapabilities: Capabilities | null;
}

/** Input data larger than this in one frame is refused, not truncated. */
export const DRIVE_INPUT_MAX_BYTES = 64 * 1024;
/** At most one `drive.refused` audit entry per link in this window; never one per keystroke. */
export const DRIVE_REFUSAL_AUDIT_MS = 60_000;
/** `remote.open` / `remote.close` give up waiting for `drive.result` after this. */
export const DRIVE_RESULT_TIMEOUT_MS = 15_000;

export interface DriveDeps {
  links(): DriveLink[];
  servedState(machineId: string): LinkState | null;
  /** True for a machine I dialed over ssh: it may never drive me, whatever my capability says (plan decision 6). */
  dialedSsh(machineId: string): boolean;
  /** True only for a live local session (running, with a terminal). */
  liveSession(sessionId: string): boolean;
  /** True only for an id in the domain's registered agents store. */
  agentExists(agentId: string): boolean;
  isDirectory(absolutePath: string): Promise<boolean>;
  /** services.ts `applyHumanInput(id, data, null)`: the C2 human input path. */
  applyHumanInput(sessionId: string, data: string): boolean;
  reportSize(
    sessionId: string,
    viewer: { machineId: string; viewId: string | null },
    report: SizeReport,
  ): void;
  peerMinor(machineId: string): number | null;
  /** The C2 `sessions.create` + `sessions.start` semantics; resolves to the new session id. */
  openSession(agentId: string, folder: string): Promise<string>;
  /** The C2 `sessions.close` semantics. */
  closeSession(sessionId: string): Promise<void>;
  send(machineId: string, frame: LinkFrame): boolean | null;
  attachmentMinor(machineId: string, direction?: 'accepted'): number | null;
  stageAttachments(
    owner: { sessionId: string; machineId: string },
    images: TerminalImage[],
    isLive: () => boolean,
  ): Promise<StagedTerminalImages>;
  discardAttachments(
    owner: { sessionId: string; machineId: string },
    batchId: string,
  ): Promise<void>;
  audit: AuditSink;
  now(): number;
  newId(): string;
  after(fn: () => void, ms: number): () => void;
  log(message: string): void;
}

export interface Drive {
  /** Serving side for drive.input/resize/open/close; viewer side for drive.result. */
  onFrame(machineId: string, frame: DriveFrame, channel: LinkChannel | null): Promise<void>;
  /** Any change to a link's state or capabilities, including revoke. */
  linkChanged(machineId: string): void;
  /** Viewer side (C2 `remote.input`). Throws RpcFault `peer_unreachable` or `capability_off`. */
  input(machineId: string, sessionId: string, data: string): void;
  /** Viewer side (C2 `remote.resize`). */
  size(machineId: string, sessionId: string, viewId: string | null, report: SizeReport): void;
  /** Viewer side (C2 `remote.open`). Resolves on `drive.result`. */
  open(machineId: string, agentId: string, folder: string): Promise<{ sessionId: string }>;
  /** Viewer side (C2 `remote.close`). */
  close(machineId: string, sessionId: string): Promise<void>;
  stageImages(machineId: string, sessionId: string, images: TerminalImage[]): Promise<StagedImages>;
  discardImages(machineId: string, sessionId: string, batchId: string): void;
  stop(): void;
}

const live = (state: LinkState) => state === 'up' || state === 'degraded';

/** The capability seam: I let this machine drive right now. Never consults the peer's record. */
export function driveAllowed(link: DriveLink | undefined): boolean {
  return link !== undefined && live(link.state) && link.capabilities.drive === true;
}

/** Terminal dimensions a remote resize may ask for; the peer's own geometry is never trusted. */
const MAX_DIMENSION = 10_000;

const dimension = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_DIMENSION;

/** Folder segments split on either separator, so a `..` is caught on every platform. */
const hasParentSegment = (folder: string): boolean => folder.split(/[\\/]+/).includes('..');

type StagedImages = StagedTerminalImages & { windows: boolean };
type DriveReply = string | null | StagedImages;
interface Pending {
  machineId: string;
  cancel(): void;
  kind: 'session' | 'images';
  resolve(value: DriveReply): void;
  reject(error: Error): void;
}

export function createDrive(deps: DriveDeps): Drive {
  /** The last `drive.refused` audit per link, so a flood of keystrokes audits once a minute. */
  const lastRefusal = new Map<string, number>();
  /** Sessions with a drive.start audit for each link-up, cleared when the link stops driving. */
  const started = new Map<string, Set<string>>();
  const pending = new Map<string, Pending>();
  const link = (machineId: string) => deps.links().find((l) => l.machineId === machineId);
  const allowed = (machineId: string): boolean => {
    const state = deps.servedState(machineId);
    return state !== null && live(state) && link(machineId)?.capabilities.drive === true;
  };

  const canStage = (machineId: string, sessionId: string) =>
    !deps.dialedSsh(machineId) &&
    link(machineId)?.trust !== 'guest' &&
    (deps.attachmentMinor(machineId, 'accepted') ?? 0) >= DRIVE_ATTACHMENTS_MIN_MINOR &&
    allowed(machineId) &&
    deps.liveSession(sessionId);

  const refuse = (machineId: string, reason: string): void => {
    const at = deps.now();
    const last = lastRefusal.get(machineId);
    if (last !== undefined && at - last < DRIVE_REFUSAL_AUDIT_MS) return;
    lastRefusal.set(machineId, at);
    deps.audit.record({ kind: 'drive.refused', peer: machineId, detail: { reason } });
  };

  const stopFor = (machineId: string): void => {
    const sessions = started.get(machineId);
    if (!sessions) return;
    started.delete(machineId);
    for (const sessionId of sessions)
      deps.audit.record({ kind: 'drive.stop', peer: machineId, detail: { sessionId } });
  };

  const finish = (
    requestId: string,
    outcome: { ok: true; value: DriveReply } | { ok: false; error: Error },
  ): void => {
    const p = pending.get(requestId);
    if (!p) return;
    pending.delete(requestId);
    p.cancel();
    if (outcome.ok) p.resolve(outcome.value);
    else p.reject(outcome.error);
  };

  const answer = (
    machineId: string,
    requestId: string,
    ok: boolean,
    sessionId: string | null,
    error: string | null,
  ): void => {
    deps.send(machineId, { t: 'drive.result', requestId, ok, sessionId, error });
  };

  /** A dialed ssh peer's drive requests are refused and audited; a request still gets its answer. */
  const refuseDialed = (machineId: string, requestId: string | null): void => {
    refuse(machineId, 'dialed_ssh');
    if (requestId !== null) answer(machineId, requestId, false, null, 'refused');
  };

  const serveInput = (machineId: string, frame: { sessionId: string; data: string }): void => {
    if (!allowed(machineId)) {
      refuse(machineId, 'capability_off');
      return;
    }
    if (!deps.liveSession(frame.sessionId)) {
      refuse(machineId, 'no_session');
      return;
    }
    if (Buffer.byteLength(frame.data, 'utf8') > DRIVE_INPUT_MAX_BYTES) {
      refuse(machineId, 'too_large');
      return;
    }
    if (!deps.applyHumanInput(frame.sessionId, frame.data)) return;
    let sessions = started.get(machineId);
    if (!sessions) {
      sessions = new Set();
      started.set(machineId, sessions);
    }
    if (sessions.has(frame.sessionId)) return;
    sessions.add(frame.sessionId);
    deps.audit.record({
      kind: 'drive.start',
      peer: machineId,
      detail: { sessionId: frame.sessionId },
    });
  };

  const serveResize = (
    machineId: string,
    frame: Extract<DriveFrame, { t: 'drive.resize' | 'drive.size' }>,
  ): void => {
    if (!allowed(machineId)) {
      refuse(machineId, 'capability_off');
      return;
    }
    if (!deps.liveSession(frame.sessionId)) {
      refuse(machineId, 'no_session');
      return;
    }
    if (!dimension(frame.cols) || !dimension(frame.rows)) {
      refuse(machineId, 'bad_size');
      return;
    }
    deps.reportSize(
      frame.sessionId,
      { machineId, viewId: frame.t === 'drive.size' ? frame.viewId : null },
      {
        size: { cols: frame.cols, rows: frame.rows },
        claim: frame.t === 'drive.resize' || frame.claim,
      },
    );
  };

  const serveOpen = async (
    machineId: string,
    frame: { requestId: string; agentId: string; folder: string },
  ): Promise<void> => {
    if (!allowed(machineId)) {
      refuse(machineId, 'capability_off');
      answer(machineId, frame.requestId, false, null, 'capability_off');
      return;
    }
    const { agentId, folder } = frame;
    if (
      !deps.agentExists(agentId) ||
      !path.isAbsolute(folder) ||
      hasParentSegment(folder) ||
      !(await deps.isDirectory(folder))
    ) {
      refuse(machineId, 'bad_open');
      answer(machineId, frame.requestId, false, null, 'refused');
      return;
    }
    // The await above is where drive can be turned off or the link revoked: check again before acting.
    if (!allowed(machineId)) {
      refuse(machineId, 'capability_off');
      answer(machineId, frame.requestId, false, null, 'capability_off');
      return;
    }
    try {
      const sessionId = await deps.openSession(agentId, folder);
      answer(machineId, frame.requestId, true, sessionId, null);
    } catch (err) {
      deps.log(`drive open failed: ${String(err)}`);
      answer(machineId, frame.requestId, false, null, 'refused');
    }
  };

  const serveClose = async (
    machineId: string,
    frame: { requestId: string; sessionId: string },
  ): Promise<void> => {
    if (!allowed(machineId)) {
      refuse(machineId, 'capability_off');
      answer(machineId, frame.requestId, false, null, 'capability_off');
      return;
    }
    if (!deps.liveSession(frame.sessionId)) {
      answer(machineId, frame.requestId, false, null, 'unknown_session');
      return;
    }
    try {
      await deps.closeSession(frame.sessionId);
      answer(machineId, frame.requestId, true, null, null);
    } catch (err) {
      deps.log(`drive close failed: ${String(err)}`);
      answer(machineId, frame.requestId, false, null, 'refused');
    }
  };

  /** The viewer's own gate: my record of the peer's link and its record of my drive. */
  const viewerGate = (machineId: string): void => {
    const l = link(machineId);
    if (!l || l.state === 'revoked') throw new RpcFault('peer_revoked', 'link revoked or unknown');
    if (!live(l.state)) throw new RpcFault('peer_unreachable', 'link is down');
    if (l.peerCapabilities?.drive !== true)
      throw new RpcFault('capability_off', 'peer has not enabled drive');
  };

  /** Sends a request that the peer answers with drive.result, and resolves on that answer. */
  const call = (
    machineId: string,
    build: (requestId: string) => LinkFrame,
    kind: Pending['kind'] = 'session',
  ): Promise<DriveReply> =>
    new Promise((resolve, reject) => {
      viewerGate(machineId);
      const requestId = deps.newId();
      const cancel = deps.after(
        () =>
          finish(requestId, {
            ok: false,
            error: new RpcFault('peer_unreachable', 'no drive.result from the peer in time'),
          }),
        DRIVE_RESULT_TIMEOUT_MS,
      );
      pending.set(requestId, { machineId, kind, cancel, resolve, reject });
      if (deps.send(machineId, build(requestId)) !== true)
        finish(requestId, {
          ok: false,
          error: new RpcFault('peer_unreachable', 'link is down'),
        });
    });

  return {
    async onFrame(machineId, frame, channel) {
      const transport = link(machineId)?.transport;
      const fromController =
        transport === 'tls'
          ? channel === null
          : channel === 'accepted' && !deps.dialedSsh(machineId);
      switch (frame.t) {
        case 'drive.input':
          if (!fromController) return refuseDialed(machineId, null);
          return serveInput(machineId, frame);
        case 'drive.size':
        case 'drive.resize':
          if (!fromController) return refuseDialed(machineId, null);
          return serveResize(machineId, frame);
        case 'drive.open':
          if (!fromController) return refuseDialed(machineId, frame.requestId);
          return serveOpen(machineId, frame);
        case 'drive.close':
          if (!fromController) return refuseDialed(machineId, frame.requestId);
          return serveClose(machineId, frame);
        case 'drive.discard':
          if (fromController && canStage(machineId, frame.sessionId)) {
            await deps.discardAttachments({ machineId, sessionId: frame.sessionId }, frame.batchId);
          }
          return;
        case 'drive.stage': {
          const owner = { machineId, sessionId: frame.sessionId };
          const isLive = () => fromController && canStage(machineId, frame.sessionId);
          let result: StagedImages | null = null;
          try {
            if (isLive()) {
              const images = decodeTerminalImages(frame.images);
              const staged = await deps.stageAttachments(owner, images, isLive);
              if (isLive()) {
                result = { ...staged, windows: process.platform === 'win32' };
                deps.audit.record({
                  kind: 'drive.stage',
                  peer: machineId,
                  detail: {
                    sessionId: frame.sessionId,
                    count: images.length,
                    bytes: images.reduce((total, image) => total + image.bytes.length, 0),
                  },
                });
              } else {
                await deps.discardAttachments(owner, staged.batchId);
              }
            } else {
              refuse(machineId, 'image_stage_refused');
            }
          } catch {
            deps.log('remote image staging failed');
          }
          deps.send(machineId, { t: 'drive.staged', requestId: frame.requestId, result });
          return;
        }
        case 'drive.staged': {
          const p = pending.get(frame.requestId);
          if (!p || p.machineId !== machineId || p.kind !== 'images') return;
          if (frame.result && link(machineId)?.peerCapabilities?.drive === true) {
            finish(frame.requestId, { ok: true, value: frame.result });
          } else {
            finish(frame.requestId, {
              ok: false,
              error: new RpcFault('refused', 'The linked terminal could not stage these images.'),
            });
          }
          return;
        }
        case 'drive.result': {
          const p = pending.get(frame.requestId);
          if (!p || p.machineId !== machineId || p.kind !== 'session') return;
          if (frame.ok) {
            finish(frame.requestId, { ok: true, value: frame.sessionId });
            return;
          }
          finish(frame.requestId, {
            ok: false,
            error: new RpcFault(
              frame.error === 'capability_off' ? 'capability_off' : 'refused',
              frame.error ?? 'refused',
            ),
          });
          return;
        }
      }
    },
    linkChanged(machineId) {
      const l = link(machineId);
      if (!allowed(machineId)) stopFor(machineId);
      if (l && live(l.state)) {
        if (l.peerCapabilities?.drive !== true) {
          for (const [requestId, p] of pending) {
            if (p.machineId === machineId && p.kind === 'images') {
              finish(requestId, {
                ok: false,
                error: new RpcFault(
                  'capability_off',
                  'The linked machine disabled terminal drive.',
                ),
              });
            }
          }
        }
        return;
      }
      const revoked = !l || l.state === 'revoked';
      for (const [requestId, p] of [...pending]) {
        if (p.machineId !== machineId) continue;
        finish(requestId, {
          ok: false,
          error: revoked
            ? new RpcFault('peer_revoked', 'link revoked or unknown')
            : new RpcFault('peer_unreachable', 'link is down'),
        });
      }
    },
    input(machineId, sessionId, data) {
      viewerGate(machineId);
      if (deps.send(machineId, { t: 'drive.input', sessionId, data }) !== true)
        throw new RpcFault('peer_unreachable', 'link is down');
    },
    size(machineId, sessionId, viewId, { size, claim }) {
      viewerGate(machineId);
      const modern = viewId !== null && (deps.peerMinor(machineId) ?? 0) >= SIZE_OWNER_MIN_MINOR;
      if (!modern && !claim) return;
      const frame: LinkFrame = modern
        ? { t: 'drive.size', viewId, sessionId, ...size, claim }
        : { t: 'drive.resize', sessionId, ...size };
      if (deps.send(machineId, frame) !== true)
        throw new RpcFault('peer_unreachable', 'link is down');
    },
    open(machineId, agentId, folder) {
      return call(machineId, (requestId) => ({
        t: 'drive.open',
        requestId,
        agentId,
        folder,
      })).then((sessionId) => {
        if (typeof sessionId !== 'string')
          throw new RpcFault('refused', 'peer returned no session');
        return { sessionId };
      });
    },
    async close(machineId, sessionId) {
      await call(machineId, (requestId) => ({ t: 'drive.close', requestId, sessionId }));
    },
    async stageImages(machineId, sessionId, images) {
      if (link(machineId)?.trust === 'guest') {
        throw new RpcFault(
          'capability_off',
          'Image paste is available on your own linked machines.',
        );
      }
      viewerGate(machineId);
      if ((deps.attachmentMinor(machineId) ?? 0) < DRIVE_ATTACHMENTS_MIN_MINOR) {
        throw new RpcFault('peer_incompatible', 'Update the linked machine to paste images.');
      }
      const result = await call(
        machineId,
        (requestId) => ({
          t: 'drive.stage',
          requestId,
          sessionId,
          images: images.map(({ extension, bytes }) => ({
            extension,
            base64: bytes.toString('base64'),
          })),
        }),
        'images',
      );
      if (!result || typeof result === 'string')
        throw new RpcFault('refused', 'The linked terminal returned no image paths.');
      return result;
    },
    discardImages(machineId, sessionId, batchId) {
      viewerGate(machineId);
      if (
        link(machineId)?.trust !== 'guest' &&
        (deps.attachmentMinor(machineId) ?? 0) >= DRIVE_ATTACHMENTS_MIN_MINOR
      ) {
        deps.send(machineId, { t: 'drive.discard', sessionId, batchId });
      }
    },
    stop() {
      for (const machineId of [...started.keys()]) stopFor(machineId);
      for (const requestId of [...pending.keys()])
        finish(requestId, {
          ok: false,
          error: new RpcFault('unavailable', 'drive stopped'),
        });
    },
  };
}
