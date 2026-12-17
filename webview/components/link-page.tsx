import { useEffect, useRef, useState } from 'react';
import type { McpUiState } from '../../src/conduit-mcp/ui-types';
import { AGENT_MANAGE_MIN_MINOR } from '../../src/contracts/link-protocol';
import type { NetworkLinkView } from '../../src/contracts/network-state';
import type { Capability } from '../../src/contracts/remote-principal';
import { triggerMenu } from '../../src/menu-position';
import type { GuestNetworkRequest, GuestNetworkResult } from '../../src/protocol';
import type { SpacesView } from '../../src/sidebar-view';
import type { Project, Session } from '../../src/types';
import { post } from '../bridge';
import { IconMore } from '../icons';
import { ownCapabilityValue, sshDriveHint } from '../link-capabilities';
import { setAlertsMuted } from '../machines-store';
import { clock, MACHINES_STR } from '../machines-strings';
import { setLinkCapability } from '../network-store';
import { type RemoteKey, type RemoteSessionRow, remoteAgentLabel } from '../remote-sessions';
import type { ConfirmState } from './confirm-dialog';
import { ContextMenu, type MenuItem, type MenuState } from './context-menu';
import { GuestAccess } from './guest-access';
import {
  type Connection,
  ConnectionTile,
  connectionStatus,
  type MachineAction,
} from './links-panel';
import { RenameInput } from './session-card';
import { Toggle } from './toggle';

export function machineStateAction(
  connection: Connection & { kind: 'machine' },
): MachineAction | null {
  const { machine, error } = connection;
  if (error?.code === 'ssh_needs_person' || machine.state === 'disabled') return 'connect';
  if (machine.state === 'identity-changed' || machine.state === 'incompatible') return 'copyFix';
  if (machine.state === 'down' || error) return 'retry';
  return null;
}

export function machineActionLabel(action: MachineAction): string {
  return {
    connect: MACHINES_STR.connect,
    retry: MACHINES_STR.retryNow,
    copyFix: MACHINES_STR.copyFix,
    disconnect: MACHINES_STR.disconnect,
  }[action];
}

const capabilityLabels: Record<Capability, string> = {
  messaging: 'Message its agents',
  monitor: 'Watch its sessions',
  drive: 'Type into its sessions',
};

export function MachineCapabilities({ link }: { link: NetworkLinkView }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async (capability: Capability) => {
    setBusy(true);
    setError('');
    const result = await setLinkCapability(
      link.machineId,
      capability,
      !link.capabilities[capability],
      link.editToken,
    );
    setBusy(false);
    if (result !== 'ok')
      setError(
        result === 'conflict'
          ? 'This link changed. Review its current settings and try again.'
          : 'The capability could not be changed.',
      );
  };
  const sshController = link.transport === 'ssh';
  const capabilities: Capability[] = ['messaging', 'monitor', 'drive'];
  return (
    <section className="link-page__section">
      <h2>Agents here may</h2>
      {capabilities.map((capability) => {
        const ssh = capability === 'drive' && sshController;
        const value = ownCapabilityValue(link, capability, sshController);
        return (
          <div key={capability} className="link-page__line" data-readonly={ssh ? '' : undefined}>
            <span>
              {capabilityLabels[capability]} {ssh && <small>{sshDriveHint(value)}</small>}
            </span>
            <Toggle
              ariaLabel={capabilityLabels[capability]}
              value={value === true}
              disabled={busy || ssh}
              onChange={() => void change(capability)}
            />
          </div>
        );
      })}
      {error && (
        <p className="modal__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function MachineAlerts({ link }: { link: Extract<NetworkLinkView, { trust: 'own' }> }) {
  const stored = link.alertsMuted === true;
  const linkRef = useRef(link);
  linkRef.current = link;
  const [pending, setPending] = useState<{
    muted: boolean;
    acknowledgedWith: typeof link | null;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (pending?.acknowledgedWith && pending.acknowledgedWith !== link) setPending(null);
  }, [link, pending]);

  const change = async (muted: boolean) => {
    setPending({ muted, acknowledgedWith: null });
    setFailed(false);
    if (await setAlertsMuted(link.machineId, muted)) {
      setPending({ muted, acknowledgedWith: linkRef.current });
      post({ type: 'network:get' });
    } else {
      setPending(null);
      setFailed(true);
    }
  };

  return (
    <section className="link-page__section">
      <h2>{MACHINES_STR.alerts}</h2>
      <div className="link-page__line">
        <span>{MACHINES_STR.muteAlerts}</span>
        <Toggle
          ariaLabel={MACHINES_STR.muteAlerts}
          value={pending?.muted ?? stored}
          onChange={(muted) => void change(muted)}
          disabled={pending !== null}
        />
      </div>
      {failed && (
        <p className="modal__error" role="alert">
          {MACHINES_STR.muteFailed}
        </p>
      )}
    </section>
  );
}

export function LinkPage({
  connection,
  appVersion,
  sessions,
  spaces,
  spaceSort,
  mcp,
  ownLink,
  remoteRows,
  menuItems,
  accessPending,
  onAccessChange,
  onConfirm,
  onMachineAction,
  onOpenRemote,
  onMessage,
  onRules,
  requestCount,
  onRequest,
  onRemove,
  renaming,
  onRename,
  error,
}: {
  connection: Connection;
  appVersion?: string;
  sessions: readonly Session[];
  spaces: readonly Project[];
  spaceSort: SpacesView['sort'];
  mcp: McpUiState | null;
  ownLink?: NetworkLinkView;
  remoteRows: readonly RemoteSessionRow[];
  menuItems: MenuItem[];
  accessPending: boolean;
  onAccessChange: (request: GuestNetworkRequest) => Promise<GuestNetworkResult>;
  onConfirm: (state: ConfirmState) => void;
  onMachineAction: (action: MachineAction) => void;
  onOpenRemote: (key: RemoteKey) => void;
  onMessage: (handle: string) => void;
  onRules: () => void;
  requestCount: number;
  onRequest: () => void;
  onRemove: () => void;
  renaming: boolean;
  onRename: (draft: string | null) => void;
  error?: string;
}) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [clipboardError, setClipboardError] = useState('');
  const { name, kind } = connection;
  const status = connectionStatus(connection);
  const state = kind === 'person' ? connection.link.state : connection.machine.state;
  const offlineSince = kind === 'person' ? connection.link.since : connection.machine.last_seen;
  const since = offlineSince ? ` since ${clock(offlineSince)}` : '';
  const offline = `Offline${since}`;
  const revoked = state === 'revoked';
  const identityChanged = state === 'identity-changed';
  const action = kind === 'machine' ? machineStateAction(connection) : null;
  const fix =
    kind === 'machine'
      ? MACHINES_STR.fixLine(connection.machine, appVersion)
      : `Update Conduit here and on ${name}’s computer to the same version.`;
  const machineError = kind === 'machine' ? connection.error : undefined;
  const copyFix = async () => {
    try {
      await navigator.clipboard.writeText(fix);
      setClipboardError('');
    } catch {
      setClipboardError('Could not copy the fix.');
    }
  };
  let banner = '';
  if (
    state === 'up' &&
    ownLink?.trust === 'own' &&
    ownLink.protocolMinor !== undefined &&
    ownLink.protocolMinor < AGENT_MANAGE_MIN_MINOR
  )
    banner = MACHINES_STR.remoteUpdateSteps(name);
  if (state === 'connecting') banner = 'Connecting…';
  if (state === 'degraded') banner = 'Slow connection';
  if (state === 'down')
    banner =
      kind === 'person'
        ? `${offline}. Messages wait and arrive when ${name} is back. You can still change access.`
        : `Can’t reach ${name}${since}. Its sessions keep running there. Messages wait and arrive once. Typing is paused and never replayed.`;
  if (state === 'disabled') banner = 'Disconnected.';
  if (state === 'incompatible') banner = `Needs a Conduit update. ${fix}`;
  if (identityChanged)
    banner =
      kind === 'person'
        ? `${name}’s identity changed, so access is suspended. If they reinstalled Conduit, remove them and invite them again.`
        : `Conduit on ${name} has a new identity. If you reinstalled it, remove ${name} here and add it again.`;
  if (revoked)
    banner = `${name} removed this connection. Nothing more can be sent. Messages and files you already have stay with you.`;
  if (machineError?.code === 'ssh_needs_person') banner = status.label;
  const fault =
    machineError &&
    machineError.code !== 'ssh_needs_person' &&
    !identityChanged &&
    state !== 'incompatible'
      ? MACHINES_STR.errorText(machineError)
      : null;

  return (
    <article className="link-page docpage">
      <header className="link-page__header">
        <ConnectionTile kind={kind} name={name} />
        <div className="link-page__identity">
          {renaming ? (
            <RenameInput name={name} label={`Rename ${name}`} onEnd={onRename} />
          ) : (
            <h1>
              <bdi>{name}</bdi>
            </h1>
          )}
          <span className="connection-status" data-tone={status.tone}>
            {machineError?.code === 'ssh_needs_person'
              ? 'Needs you'
              : state === 'up'
                ? 'Online'
                : state === 'down'
                  ? offline
                  : revoked
                    ? 'Removed'
                    : status.word.charAt(0).toUpperCase() + status.word.slice(1)}
          </span>
        </div>
        {kind === 'person' && (
          <button
            type="button"
            className="btn"
            disabled={revoked || identityChanged || state === 'incompatible'}
            onClick={() => onMessage('you')}
          >
            Message
          </button>
        )}
        {action && (
          <button type="button" className="btn" onClick={() => onMachineAction(action)}>
            {action === 'retry' && fault && state !== 'down' ? 'Retry' : machineActionLabel(action)}
          </button>
        )}
        <button
          type="button"
          className="iconbtn"
          aria-label={`Actions for ${name}`}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) =>
            setMenu({
              ...triggerMenu(e.currentTarget.getBoundingClientRect()),
              keyboard: e.detail === 0,
              items: menuItems,
            })
          }
        >
          <IconMore size={16} />
        </button>
      </header>
      {banner && (
        <div className="link-page__banner" data-tone={status.tone}>
          <p role="status">{banner}</p>
          {kind === 'person' && state === 'incompatible' && (
            <button type="button" className="btn btn--sm" onClick={() => void copyFix()}>
              Copy fix
            </button>
          )}
          {(revoked || identityChanged) && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={accessPending}
              onClick={onRemove}
            >
              {revoked ? `Forget ${name}` : `Remove ${name}`}
            </button>
          )}
        </div>
      )}
      {(error || fault || clipboardError) && (
        <p className="modal__error" role="alert">
          {error || fault || clipboardError}
        </p>
      )}
      {kind === 'person' && connection.link.access && (
        <>
          <GuestAccess
            link={connection.link}
            access={connection.link.access}
            run={onAccessChange}
            sessions={sessions}
            spaces={spaces}
            spaceSort={spaceSort}
            mcp={mcp}
            disabled={accessPending || identityChanged || state === 'incompatible'}
            onConfirm={onConfirm}
          />
          <section className="link-page__section">
            <h2>
              From <bdi>{name}</bdi>
            </h2>
            {connection.link.guestDirectory
              .filter((row) => !('kind' in row))
              .map((row) => (
                <div key={row.handle} className="link-page__line">
                  <span>
                    <bdi>{row.label}</bdi>
                    {'tasks' in row && row.tasks && <small> takes tasks</small>}
                  </span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={identityChanged || state === 'incompatible'}
                    onClick={() => onMessage(row.handle)}
                  >
                    Message
                  </button>
                </div>
              ))}
            {!connection.link.guestDirectory.some((row) => !('kind' in row)) && <p>Nothing yet</p>}
          </section>
        </>
      )}
      {kind === 'machine' && (
        <>
          <section className="link-page__section">
            <h2>Sessions</h2>
            {state !== 'up' && state !== 'degraded' ? (
              <p>Unavailable while offline</p>
            ) : remoteRows.length === 0 ? (
              <p>None running</p>
            ) : (
              remoteRows.map((row) => (
                <div className="link-page__line" key={row.id}>
                  <span>
                    <bdi>{row.session.label}</bdi>{' '}
                    <small>{remoteAgentLabel(row.session.agent, ownLink?.snapshot?.agents)}</small>
                  </span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => onOpenRemote(row.key)}
                  >
                    Open
                  </button>
                </div>
              ))
            )}
          </section>
          {ownLink && <MachineCapabilities link={ownLink} />}
          {ownLink?.trust === 'own' && ownLink.transport === 'ssh' && (
            <MachineAlerts key={ownLink.machineId} link={ownLink} />
          )}
          <section className="link-page__section link-page__line">
            <h2>Rules and activity</h2>
            <div className="link-page__rules-actions">
              {requestCount > 0 && (
                <button
                  type="button"
                  className="link-page__request-badge"
                  aria-label={`${requestCount} pending ${requestCount === 1 ? 'request' : 'requests'}`}
                  onClick={onRequest}
                >
                  {requestCount}
                </button>
              )}
              <button type="button" className="btn btn--sm" onClick={onRules} disabled={!ownLink}>
                Open
              </button>
            </div>
          </section>
        </>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </article>
  );
}
