import type { LogLevel } from '@conduit/protocol/log-record';
import type { AboutInfo } from '@conduit/workspace/protocol';
import { isPreview } from '@conduit/workspace/workbench/changelog';
import { type RefObject, useEffect, useState } from 'react';
import { copyDiagnostics, isDesktop, openExternal, readLogTail, revealLogs } from '../../bridge';
import { Segmented } from '../../components/segmented';
import { SelectField } from '../../components/select-field';
import { Toggle } from '../../components/toggle';
import { IconCheck, IconDownload, IconRefreshCw } from '../../icons';
import { IconWorking } from '../../loading/loading';
import { RELEASES_URL, relaunchText, type UpdateStatus } from '../../release-notes/update-card';
import { CHROME_STR } from '../../shell/chrome-strings';
import { Section, SetGroup } from '../rows';
import { useSettings } from '../settings';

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
  onShowReleaseNotes,
  releaseNotesBtnRef,
}: {
  status: UpdateStatus | null;
  onCheck: () => void;
  onRelaunch: () => void;
  onShowReleaseNotes: () => void;
  releaseNotesBtnRef: RefObject<HTMLButtonElement | null>;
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
    branch = (
      <>
        <span className="about__updatestatus about__updatestatus--wrap" title={status?.message}>
          {status?.message ?? CHROME_STR.update.unsupported}
        </span>
        <AboutLink href={RELEASES_URL}>{CHROME_STR.update.releasesPage}</AboutLink>
      </>
    );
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
          <>
            <span className="about__updatestatus about__updatestatus--err about__updatestatus--wrap">
              {CHROME_STR.update.refused(status?.version)}
            </span>
            <AboutLink href={RELEASES_URL}>{CHROME_STR.update.releasesPage}</AboutLink>
          </>
        )}
        {s === 'error' && (
          <span
            className="about__updatestatus about__updatestatus--err about__updatestatus--wrap"
            title={status?.message}
          >
            {status?.message || CHROME_STR.update.checkFailed}
          </span>
        )}
        {s === 'error' && status?.command && <code>{status.command}</code>}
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

  return (
    <div className="about__updatectl">
      {branch}
      <button
        ref={releaseNotesBtnRef}
        type="button"
        className="btn btn--sm"
        onClick={onShowReleaseNotes}
      >
        {CHROME_STR.releaseNotes.tab}
      </button>
    </div>
  );
}

const GOING_BACK_URL = `${GITHUB_URL}/blob/main/docs/release/going-back.md`;

/** Which versions this computer is offered. see docs/specs/2026-12-26-preview-and-stable.md §6 */
function UpdateChannelControl({
  status,
  installed,
}: {
  status: UpdateStatus | null;
  installed?: string;
}) {
  const { settings, update } = useSettings();
  const t = CHROME_STR.update;
  const channel = settings.updateChannel;
  const kept =
    channel === 'stable' && installed !== undefined && isPreview(installed) && !status?.willInstall;
  // The mark for "Up to date" would be wrong beside it, so it says why there is nothing newer.
  const notReady = channel === 'preview' ? status?.notReady : undefined;
  return (
    <div className="about__channel">
      <Segmented
        label={t.channel}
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

const LOG_LEVEL_OPTIONS: { id: LogLevel; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'error', label: 'Error' },
  { id: 'warn', label: 'Warn' },
  { id: 'info', label: 'Info' },
  { id: 'debug', label: 'Debug' },
  { id: 'trace', label: 'Trace' },
];

function LoggingSection() {
  const { settings, update } = useSettings();
  return (
    <SetGroup title="Logging">
      <Section title="Enable logging" hint="A diagnostic file to hand over when reporting an issue">
        <Toggle value={settings.logging} onChange={(v) => update({ logging: v })} />
      </Section>
      <Section title="Log level">
        <SelectField
          ariaLabel="Log level"
          value={settings.logLevel}
          disabled={!settings.logging}
          options={LOG_LEVEL_OPTIONS.map((o) => ({ value: o.id, label: o.label }))}
          onChange={(v) => update({ logLevel: v as LogLevel })}
        />
      </Section>
      <Section title="Reveal logs">
        <button type="button" className="btn" onClick={() => revealLogs()}>
          Reveal logs
        </button>
      </Section>
      <Section
        title="Copy diagnostics"
        hint="Recent logs and versions in one file, for a bug report"
      >
        <button type="button" className="btn" onClick={() => void copyDiagnostics()}>
          Copy diagnostics
        </button>
      </Section>
    </SetGroup>
  );
}

export function About({
  about,
  updateStatus,
  onCheckUpdate,
  onRelaunch,
  releaseNotesBtnRef,
  onShowReleaseNotes,
}: {
  about?: AboutInfo;
  updateStatus: UpdateStatus | null;
  onCheckUpdate: () => void;
  onRelaunch: () => void;
  releaseNotesBtnRef: RefObject<HTMLButtonElement | null>;
  onShowReleaseNotes: () => void;
}) {
  const repoUrl = about?.repoUrl ?? GITHUB_URL;
  return (
    <div className="about">
      <div className="about__hero">
        <img className="about__logo" src="./logo.png" alt="Conduit logo" />
        <div className="about__herotext">
          <span className="about__name">Conduit</span>
          <span className="about__version">
            v{about?.version ?? '—'}
            {about && isPreview(about.version) && (
              <span className="about__previewlabel">{CHROME_STR.update.preview}</span>
            )}
          </span>
        </div>
      </div>

      <p className="about__story">
        Conduit is an agent-orchestration center for the agent era — orchestrate agents, review
        their work, accept it. A code editing, viewing and reviewing home where humans own the
        merge.
      </p>

      <div className="about__rows">
        <div className="about__row">
          <span className="about__rowlabel">Author</span>
          <span className="about__rowval">{about?.author ?? 'Nima Karami'}</span>
        </div>
        <div className="about__row">
          <span className="about__rowlabel">License</span>
          <span className="about__rowval">MIT</span>
        </div>
        <div className="about__row">
          <span className="about__rowlabel">Repository</span>
          <AboutLink href={repoUrl}>{repoUrl.replace(/^https:\/\//, '')}</AboutLink>
        </div>
        <div className="about__row">
          <span className="about__rowlabel">Updates</span>
          <UpdatesControl
            status={updateStatus}
            onCheck={onCheckUpdate}
            onRelaunch={onRelaunch}
            onShowReleaseNotes={onShowReleaseNotes}
            releaseNotesBtnRef={releaseNotesBtnRef}
          />
        </div>
        {/* A browser tab has the version of the computer it shows. */}
        {isDesktop && (
          <div className="about__row">
            <span className="about__rowlabel">{CHROME_STR.update.channel}</span>
            <UpdateChannelControl status={updateStatus} installed={about?.version} />
          </div>
        )}
      </div>

      <div className="about__runtimes">
        <span className="about__runtimestitle">Runtime</span>
        <div className="about__runtimegrid">
          <span className="about__rtlabel">Electron</span>
          <span className="about__rtval">{about?.electronVersion ?? '—'}</span>
          <span className="about__rtlabel">Node</span>
          <span className="about__rtval">{about?.nodeVersion ?? '—'}</span>
          <span className="about__rtlabel">Chromium</span>
          <span className="about__rtval">{about?.chromeVersion ?? '—'}</span>
        </div>
      </div>

      {isDesktop && <LoggingSection />}
      {isDesktop && <LogTail />}
    </div>
  );
}

/**
 * Recent log tail (Slice B): the last lines of the active log, surfaced read-only with a Copy
 * affordance for quick bug reports. The host returns already-redacted content; when logging is
 * off it reports `off` and we show a friendly note instead of an empty block. Refetched on
 * mount (the About tab only renders when open) and via an explicit Refresh.
 */
function LogTail() {
  const [state, setState] = useState<{ off: boolean; tail: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () => {
    void readLogTail(100).then(setState);
  };
  useEffect(() => {
    void readLogTail(100).then(setState);
  }, []);

  const copy = () => {
    if (!state?.tail) return;
    void navigator.clipboard.writeText(state.tail).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="about__runtimes">
      <div className="about__logtailhead">
        <span className="about__runtimestitle">Recent log</span>
        <div className="about__logtailactions">
          <button type="button" className="btn btn--sm" onClick={load}>
            Refresh
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={copy}
            disabled={!state || state.off || !state.tail}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      {state?.off ? (
        <p className="about__logtailnote" title="Turn it on in General → Logging">
          Logging is off
        </p>
      ) : (
        <pre className="about__logtail">{state?.tail || 'No recent log entries.'}</pre>
      )}
    </div>
  );
}
