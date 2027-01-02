import type { AboutInfo } from '@conduit/workspace/protocol';
import type { AppSettings } from '@conduit/workspace/settings';
import { isPreview } from '@conduit/workspace/workbench/changelog';
import type { RefObject } from 'react';
import { copyDiagnostics, isBrowserShell, isDesktop, openExternal, revealLogs } from '../../bridge';
import { Segmented } from '../../components/segmented';
import { IconCheck, IconDownload, IconRefreshCw } from '../../icons';
import { IconWorking } from '../../loading/loading';
import { RELEASES_URL, relaunchText, type UpdateStatus } from '../../release-notes/update-card';
import { CHROME_STR } from '../../shell/chrome-strings';
import { Section } from '../rows';
import type { SettingGroup } from '../setting-groups';

/* Only reached if the host never delivered `about` (the mock bridge in a browser preview).
   The real value comes from package.json's publish config — see readAboutInfo. */
const GITHUB_URL = 'https://github.com/nima-karami/conduit';

function AboutLink({ href, children }: { href: string; children: React.ReactNode }) {
  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    const handled = openExternal(href);
    // Fallback for the browser preview: open in a new tab.
    if (!handled) window.open(href, '_blank', 'noopener,noreferrer');
  };
  return (
    <a className="about__link" href={href} onClick={handleClick}>
      {children}
    </a>
  );
}

/**
 * The Updates row control. Reflects the full update lifecycle inline (rather than via a
 * transient toast): an idle "Check now" button, a spinner while checking, an "Up to date"
 * confirmation, download progress, and a "Relaunch" action once an update is staged.
 */
function UpdatesControl({
  status,
  onCheck,
  onRelaunch,
}: {
  status: UpdateStatus | null;
  onCheck: () => void;
  onRelaunch: () => void;
}) {
  const s = status?.status;
  let branch: React.ReactNode;

  if (s === 'ready') {
    branch = (
      <>
        <span className="about__updatestatus about__updatestatus--ready">
          <IconRefreshCw size={13} />v{status?.version ?? '?'} ready
        </span>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          title={relaunchText().title}
          onClick={onRelaunch}
        >
          {relaunchText('Relaunch').label}
        </button>
      </>
    );
  } else if (s === 'available' || s === 'downloading') {
    branch = (
      <span className="about__updatestatus">
        <IconDownload size={13} />
        {s === 'downloading' ? `Downloading… ${status?.percent ?? 0}%` : 'Update available'}
      </span>
    );
  } else if (s === 'unsupported') {
    branch = <AboutLink href={RELEASES_URL}>{CHROME_STR.update.releasesPage}</AboutLink>;
  } else {
    const checking = s === 'checking';
    branch = (
      <>
        {s === 'up-to-date' && !status?.notReady && (
          <span className="about__updatestatus about__updatestatus--ok">
            <IconCheck size={13} />
            Up to date
          </span>
        )}
        {s === 'no-preview' && (
          <span className="about__updatestatus">{CHROME_STR.update.noPreview}</span>
        )}
        {s === 'refused' && (
          <AboutLink href={RELEASES_URL}>{CHROME_STR.update.releasesPage}</AboutLink>
        )}
        <button
          type="button"
          className="btn btn--sm"
          onClick={onCheck}
          disabled={checking}
          aria-busy={checking || undefined}
        >
          {checking && <IconWorking size={12} />}
          {s === 'error' ? 'Retry' : 'Check now'}
        </button>
      </>
    );
  }

  return <div className="about__updatectl">{branch}</div>;
}

function updateDetail(status: UpdateStatus | null) {
  let message: string;
  switch (status?.status) {
    case 'unsupported':
      message = status.message ?? CHROME_STR.update.unsupported;
      break;
    case 'refused':
      message = CHROME_STR.update.refused(status.version);
      break;
    case 'error':
      message = status.message || CHROME_STR.update.checkFailed;
      break;
    default:
      return null;
  }
  return (
    <>
      <span className="about__updatestatus about__updatestatus--wrap" title={message}>
        {message}
      </span>
      {status.status === 'error' && status.command && <code>{status.command}</code>}
    </>
  );
}

const GOING_BACK_URL = `${GITHUB_URL}/blob/main/docs/release/going-back.md`;

/** Which versions this computer is offered. see docs/specs/2026-12-26-preview-and-stable.md §6 */
function UpdateChannelControl({
  status,
  installed,
  settings,
  update,
}: {
  status: UpdateStatus | null;
  installed?: string;
  settings: AppSettings;
  update(patch: Partial<AppSettings>): void;
}) {
  const t = CHROME_STR.update;
  const channel = settings.updateChannel;
  const kept =
    channel === 'stable' && installed !== undefined && isPreview(installed) && !status?.willInstall;
  // The mark for "Up to date" would be wrong beside it, so it says why there is nothing newer.
  const notReady = channel === 'preview' ? status?.notReady : undefined;
  return (
    <div className="about__channel">
      <Segmented
        label="Versions"
        value={channel}
        options={[
          { id: 'stable', label: t.stable },
          { id: 'preview', label: t.preview, name: `${t.preview}. ${t.previewHint}` },
        ]}
        onChange={(updateChannel) => update({ updateChannel })}
        // Each value walked through would be saved, and the update on offer taken back.
        selectOnArrow={false}
      />
      {channel === 'preview' && <p className="about__channelnote">{t.previewHint}</p>}
      <div role="status">
        {notReady && <p className="about__channelnote">{t.notReady(notReady)}</p>}
        {status?.willInstall && (
          <p className="about__channelnote">{t.willInstall(status.willInstall)}</p>
        )}
        {kept && <p className="about__channelnote">{t.previewKept}</p>}
      </div>
      {kept && <AboutLink href={GOING_BACK_URL}>{t.goingBack}</AboutLink>}
    </div>
  );
}

function WebUpdates({
  status,
  onCheck,
  onReload,
}: {
  status: UpdateStatus | null;
  onCheck(): void;
  onReload(): void;
}) {
  if (status?.status === 'ready')
    return (
      <button className="btn btn--sm btn--primary" type="button" onClick={onReload}>
        Reload tab
      </button>
    );
  if (status?.status === 'error')
    return (
      <button className="btn btn--sm" type="button" onClick={onCheck}>
        Try again
      </button>
    );
  if (status?.status === 'checking') return <span role="status">Checking…</span>;
  if (status?.status === 'up-to-date') return <span role="status">Up to date</span>;
  return null;
}

export function aboutGroups({
  about,
  updateStatus,
  onCheckUpdate,
  onRelaunch,
  releaseNotesBtnRef,
  onShowReleaseNotes,
  settings,
  update,
  mac,
  desktop = isDesktop && !isBrowserShell(),
  browser = isBrowserShell(),
}: {
  about?: AboutInfo;
  updateStatus: UpdateStatus | null;
  onCheckUpdate(): void;
  onRelaunch(): void;
  releaseNotesBtnRef: RefObject<HTMLButtonElement | null>;
  onShowReleaseNotes(): void;
  settings: AppSettings;
  update(patch: Partial<AppSettings>): void;
  mac: boolean;
  desktop?: boolean;
  browser?: boolean;
}): SettingGroup[][] {
  const runtime = [
    about?.electronVersion && `Electron ${about.electronVersion}`,
    about?.nodeVersion && `Node ${about.nodeVersion}`,
    about?.chromeVersion && `Chromium ${about.chromeVersion}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    [
      {
        title: '',
        rows: [
          {
            name: 'Conduit',
            whole: true,
            words: ['version'],
            control: (
              <div className="settings-about-version">
                <img src="./logo.png" alt="" />
                <strong>{browser ? 'Conduit for the web' : 'Conduit'}</strong>
                <span className="about__version">
                  {about?.version ?? '—'}
                  {about && isPreview(about.version) && (
                    <span className="about__previewlabel">{CHROME_STR.update.preview}</span>
                  )}
                </span>
              </div>
            ),
          },
          {
            name: 'Updates',
            whole: true,
            control: (
              <Section
                title="Updates"
                status={updateStatus?.status === 'ready' ? 'New version' : undefined}
                detail={!browser && updateDetail(updateStatus)}
                controlClassName="about__updates"
              >
                {browser ? (
                  <WebUpdates status={updateStatus} onCheck={onCheckUpdate} onReload={onRelaunch} />
                ) : (
                  <UpdatesControl
                    status={updateStatus}
                    onCheck={onCheckUpdate}
                    onRelaunch={onRelaunch}
                  />
                )}
              </Section>
            ),
          },
          desktop && {
            name: 'Versions',
            words: ['update channel', 'stable', 'preview'],
            control: (
              <UpdateChannelControl
                status={updateStatus}
                installed={about?.version}
                settings={settings}
                update={update}
              />
            ),
          },
          {
            name: 'Release notes',
            control: (
              <button
                className="btn btn--sm"
                type="button"
                ref={releaseNotesBtnRef}
                aria-label="Release notes"
                onClick={onShowReleaseNotes}
              >
                Open
              </button>
            ),
          },
          {
            name: 'Source code',
            words: ['license', 'repository'],
            control: <AboutLink href={about?.repoUrl ?? GITHUB_URL}>MIT · GitHub</AboutLink>,
          },
          desktop &&
            !!runtime && {
              name: 'Runtime',
              words: ['electron', 'node', 'chromium'],
              control: <span className="settings-about-runtime">{runtime}</span>,
            },
        ],
      },
    ],
    [
      {
        title: 'Troubleshooting',
        rows: [
          desktop && {
            name: 'Logs',
            words: ['log level', 'enable logging', 'reveal logs'],
            control: (
              <>
                <Segmented
                  label="Logs"
                  value={settings.logging ? settings.logLevel : 'off'}
                  options={[
                    { id: 'off', label: 'Off' },
                    { id: 'info', label: 'Normal' },
                    { id: 'debug', label: 'Detailed' },
                  ]}
                  onChange={(logLevel) => update({ logLevel, logging: logLevel !== 'off' })}
                />
                <button type="button" className="btn btn--sm" onClick={revealLogs}>
                  {mac ? 'Show in Finder' : 'Show in file manager'}
                </button>
              </>
            ),
          },
          desktop && {
            name: 'Diagnostics',
            words: ['copy diagnostics'],
            control: (
              <button type="button" className="btn btn--sm" onClick={() => void copyDiagnostics()}>
                Copy
              </button>
            ),
          },
        ],
      },
    ],
  ];
}
