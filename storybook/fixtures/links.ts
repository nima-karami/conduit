import {
  GUEST_CAPABILITIES,
  type MonitorSession,
  OWN_DEFAULT_CAPABILITIES,
} from '../../src/contracts/link-protocol';
import type {
  GuestAccessView,
  NetworkLinkView,
  NetworkPairingView,
} from '../../src/contracts/network-state';
import type { FileContentDTO, HostToWebview } from '../../src/protocol';
import type { Connection } from '../../webview/components/links-panel';
import type { OpenDoc } from '../../webview/docs';
import type { RemoteFileDoc } from '../../webview/remote-files-store';
import { type RemoteSessionRow, remoteKeyId } from '../../webview/remote-sessions';
import type { StoryHandlers, StoryHostSpec } from '../host/story-host';
import { demoActiveSessionId, demoHome, demoProjects } from './base';
import { reviewDiff } from './review';
import { localNetwork, machineView, workshop } from './settings-machines';

const since = '2026-01-15T09:50:00Z';

export const guestAccess: GuestAccessView = {
  sessionRows: [{ sessionId: demoActiveSessionId, level: 'inherit', label: 'Catalogue review' }],
  spaceLevels: { [demoProjects[0].id]: 'message' },
  effectiveLevels: { [demoActiveSessionId]: 'message' },
  guestAttachmentsBlockedAtHome: {},
};

const guestLink: Extract<NetworkLinkView, { trust: 'guest' }> = {
  trust: 'guest',
  machineId: 'orchard-visitor',
  editToken: 'guest-link-rev-1',
  name: 'Juniper studio',
  linkId: 'orchard-guest-link',
  transport: 'tls',
  state: 'up',
  since,
  revokedBy: null,
  addresses: ['192.0.2.24:42730'],
  capabilities: GUEST_CAPABILITIES,
  peerCapabilities: GUEST_CAPABILITIES,
  unsupported: [],
  fingerprint: 'orchard-guest-fingerprint',
  fingerprintWords: ['apple', 'fern', 'raven'],
  lastActivity: since,
  snapshot: null,
  access: guestAccess,
  guestDirectory: [
    { handle: 'you', label: 'Juniper studio', kind: 'person' },
    { handle: 'guest-catalogue', label: 'Catalogue review', tasks: true },
  ],
};

export const guestConnection: Extract<Connection, { kind: 'person' }> = {
  kind: 'person',
  id: guestLink.machineId,
  name: guestLink.name,
  link: guestLink,
};

export const machineConnection: Extract<Connection, { kind: 'machine' }> = {
  kind: 'machine',
  id: workshop.machineId,
  name: workshop.name,
  machine: machineView(workshop),
};

export const monitoredSession: MonitorSession = {
  sessionId: 'remote-catalogue',
  handle: 'catalogue-review',
  label: 'Catalogue review',
  agent: 'codex',
  presence: 'idle',
  messaging: 'connected',
  messageable: true,
  notices: 'typed',
  home: demoHome,
  roots: [],
  attention: { attentionReason: null, completions: 0 },
  completions: 0,
  limit: null,
  status: 'running',
};

export const remoteKey = { machineId: workshop.machineId, sessionId: monitoredSession.sessionId };
export const remoteRow: RemoteSessionRow = {
  key: remoteKey,
  id: remoteKeyId(remoteKey),
  machineName: workshop.name,
  machineState: 'up',
  session: monitoredSession,
  parentId: null,
};

export const workshopLink: Extract<NetworkLinkView, { trust: 'own' }> = {
  machineId: workshop.machineId,
  name: workshop.name,
  linkId: 'orchard-workshop-link',
  editToken: 'workshop-link-rev-1',
  transport: 'ssh',
  state: 'up',
  since,
  revokedBy: null,
  addresses: [],
  capabilities: OWN_DEFAULT_CAPABILITIES,
  peerCapabilities: OWN_DEFAULT_CAPABILITIES,
  unsupported: [],
  fingerprint: 'orchard-workshop-fingerprint',
  lastActivity: since,
  trust: 'own',
  snapshot: {
    seq: 1,
    sessions: [monitoredSession],
    requests: [],
    youUnread: 0,
    ownerPresence: 'here',
    agents: [{ id: 'codex', label: 'Codex' }],
  },
};

export const guestInvite: NetworkPairingView = {
  pairingId: 'orchard-guest-invite',
  trust: 'guest',
  role: 'opener',
  state: 'showing-code',
  code: ['apple', 'fern', 'raven'],
  inviteAddresses: [{ linkAddress: '192.0.2.24:42730', pairingAddress: '192.0.2.24:42731' }],
  expiresAt: '2026-01-15T10:04:00Z',
  fingerprint: null,
  peerName: null,
  peerMachineId: null,
};

export function inviteHost(pairing?: NetworkPairingView, error?: string): StoryHostSpec {
  return {
    on: {
      'network:guest': ({ method, requestId }, emit) => {
        if (method === 'pairing.cancel') {
          emit({ type: 'network:guestResult', requestId, result: { ok: true } });
          emit({ type: 'network:state', state: localNetwork });
          return;
        }
        if (method !== 'pairing.start' && method !== 'pairing.join') {
          throw new Error(`Unexpected pairing method: ${method}`);
        }
        if (error)
          emit({ type: 'network:guestResult', requestId, result: { ok: false, message: error } });
        if (pairing) {
          emit({
            type: 'network:guestResult',
            requestId,
            result: { ok: true, pairingId: pairing.pairingId },
          });
          emit({ type: 'network:state', state: { ...localNetwork, pairing } });
        }
      },
    },
  };
}

export function remoteGitHost(result?: GitReply, detail?: GitReply): StoryHostSpec {
  return {
    on: {
      ...remoteWatches,
      'remoteGit:request': ({ requestId, op }, emit) => {
        const reply = op === 'show' ? detail : result;
        if (reply) emit({ type: 'remoteGit:result', requestId, result: reply });
      },
    },
  };
}

export function remoteListingHost(result?: ListingReply): StoryHostSpec {
  return {
    on: {
      ...remoteWatches,
      'remoteFs:list': ({ requestId }, emit) => {
        if (result) emit({ type: 'remoteFs:listed', requestId, result });
      },
    },
  };
}

export function remoteFileHost(result?: FileReply): StoryHostSpec {
  return {
    on: {
      ...remoteWatches,
      'remoteFs:read': ({ requestId }, emit) => {
        if (result) emit({ type: 'remoteFs:content', requestId, result });
      },
    },
  };
}

type GitReply = Extract<HostToWebview, { type: 'remoteGit:result' }>['result'];
type ListingReply = Extract<HostToWebview, { type: 'remoteFs:listed' }>['result'];
type FileReply = Extract<HostToWebview, { type: 'remoteFs:content' }>['result'];

const remoteWatches: StoryHandlers = {
  'remoteFs:watch': () => {},
  'remoteFs:unwatch': () => {},
};

export const remoteDiffDoc: OpenDoc = {
  id: 'remote-diff:orchard-catalogue',
  kind: 'remote-diff',
  path: reviewDiff.path,
  repoRoot: demoHome,
  title: 'Sign-in redirect',
  sessionId: remoteKey.sessionId,
  machine: remoteKey,
};

export const remoteHistoryDoc: OpenDoc = {
  ...remoteDiffDoc,
  id: 'remote-history:orchard-catalogue',
  kind: 'remote-history',
  title: 'Catalogue history',
  path: demoHome,
};

export function remoteFileDoc(file: FileContentDTO): RemoteFileDoc {
  return {
    id: `remote-file:${file.path}`,
    kind: 'remote-file',
    path: file.path,
    title: file.path.split('/').at(-1) ?? file.path,
    sessionId: remoteKey.sessionId,
    machine: remoteKey,
  };
}

export const remoteReadError = { ok: false, error: 'refused' } as const;
