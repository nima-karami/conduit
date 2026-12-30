import type { LogLevel } from '@conduit/protocol/log-record';
import type { AutoResumeMode } from '@conduit/workspace/contracts/scheduler';
import type { AppSettings, ChangesViewMode } from '@conduit/workspace/settings';
import {
  AUTO_SAVE_MODES,
  type AutoSaveMode,
  type HtmlDefaultView,
} from '@conduit/workspace/settings';
import type { AgentDefinition } from '@conduit/workspace/types';
import type { FileManagerStatus } from '@conduit/workspace/workbench/os-integration/status';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import {
  browserNotificationState,
  copyDiagnostics,
  fileManagerIntegration,
  isBrowserShell,
  isDesktop,
  revealLogs,
  subscribeBrowserNotifications,
  toggleBrowserNotifications,
} from '../../bridge';
import { SelectField } from '../../components/select-field';
import { Toggle } from '../../components/toggle';
import { AUTO_SAVE_COPY } from '../../editor/auto-save-copy';
import { CHROME_STR } from '../../shell/chrome-strings';
import { AutoSaveDelayField } from '../auto-save-delay-field';
import { ConfirmButton, Section, SetGroup } from '../rows';
import { useSettings } from '../settings';
import { useSettingsTarget } from '../settings-target';
import { SetupSuggestions } from './agents';

function FileManagerSetting() {
  const id = useId();
  const [status, setStatus] = useState<FileManagerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fileManagerIntegration().then(
      (result) => {
        if (active) setStatus(result);
      },
      (error: unknown) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function change(enabled: boolean) {
    setBusy(true);
    setError('');
    try {
      setStatus(await fileManagerIntegration(enabled));
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }

  if (!status && !error) return null;
  const notice =
    status?.notice === 'missing-nautilus' ? (
      <>
        GNOME Files needs python3-nautilus. <code>sudo apt install python3-nautilus</code>
      </>
    ) : status?.notice === 'restart-files' ? (
      'Restart Files to see it'
    ) : undefined;
  return (
    <Section id={id} title="Open in Conduit from the file manager" status={error || notice}>
      <Toggle
        value={status?.enabled ?? false}
        disabled={busy || !status}
        labelledBy={id}
        describedBy={error || notice ? `${id}-status` : undefined}
        onChange={(enabled) => void change(enabled)}
      />
    </Section>
  );
}

export function General({
  settings,
  update,
  onSetChangesView,
  serverConnected,
  mac,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
  onSetChangesView: (view: ChangesViewMode) => void;
  serverConnected: boolean;
  mac: boolean;
}) {
  const notification = useSyncExternalStore(
    subscribeBrowserNotifications,
    browserNotificationState,
  );
  return (
    <>
      <div className="settcol">
        <SetGroup title="Sessions">
          {isDesktop && (
            <Section title="Ask how to open files and folders from the OS">
              <Toggle
                value={settings.askOsOpen}
                onChange={(v) => update({ askOsOpen: v })}
                ariaLabel="Ask how to open files and folders from the OS"
              />
            </Section>
          )}
          <Section title="Auto-switch to new session">
            <Toggle
              value={settings.autoSwitchSession}
              onChange={(v) => update({ autoSwitchSession: v })}
            />
          </Section>
          <Section title="Confirm before closing a running session">
            <Toggle
              value={settings.confirmCloseRunning}
              onChange={(v) => update({ confirmCloseRunning: v })}
            />
          </Section>
        </SetGroup>

        <SetGroup title="Notifications">
          <Section
            title="OS notifications when a background session finishes"
            hint={CHROME_STR.settings.osAttention(mac)}
            status={
              notification !== undefined && (
                <span className="set__notification-status" role="status">
                  {notification === 'blocked' ? CHROME_STR.settings.notificationsBlocked : ''}
                </span>
              )
            }
          >
            <Toggle
              value={notification === undefined ? settings.osAttention : notification === 'on'}
              onChange={(v) =>
                notification === undefined
                  ? update({ osAttention: v })
                  : void toggleBrowserNotifications()
              }
            />
          </Section>
          {!isBrowserShell() && mac && (
            <Section
              title={CHROME_STR.settings.menuBarIcon}
              hint={CHROME_STR.settings.menuBarIconDesc}
            >
              <Toggle
                value={settings.menuBarIcon}
                onChange={(v) => update({ menuBarIcon: v })}
                ariaLabel={CHROME_STR.settings.menuBarIcon}
              />
            </Section>
          )}
        </SetGroup>
      </div>
      <div className="settcol">
        <SetGroup title="Editor">
          <Section title={AUTO_SAVE_COPY.settingLabel} hint={AUTO_SAVE_COPY.settingDesc}>
            <SelectField
              ariaLabel={AUTO_SAVE_COPY.settingLabel}
              value={settings.autoSave}
              options={AUTO_SAVE_MODES.map((m) => ({
                value: m,
                label: AUTO_SAVE_COPY.modeLabels[m],
              }))}
              onChange={(v) => update({ autoSave: v as AutoSaveMode })}
            />
          </Section>
          {settings.autoSave === 'afterDelay' && (
            <Section title={AUTO_SAVE_COPY.delayLabel}>
              <AutoSaveDelayField
                value={settings.autoSaveDelay}
                onCommit={(ms) => update({ autoSaveDelay: ms })}
              />
            </Section>
          )}
          <Section title="Minimap">
            <Toggle value={settings.editorMinimap} onChange={(v) => update({ editorMinimap: v })} />
          </Section>
          <Section
            title="Change markers"
            hint="Marks lines that differ from HEAD in the gutter, ruler and minimap"
          >
            <Toggle
              value={settings.editorChangeMarkers}
              onChange={(v) => update({ editorChangeMarkers: v })}
            />
          </Section>
          <Section title="Word wrap" hint="Alt+Z in the editor">
            <Toggle value={settings.wordWrap} onChange={(v) => update({ wordWrap: v })} />
          </Section>
          <Section title="HTML files open as">
            <SelectField
              ariaLabel="HTML files open as"
              value={settings.htmlDefaultView}
              options={[
                { value: 'preview', label: 'Rendered page' },
                { value: 'source', label: 'Source' },
              ]}
              onChange={(v) => update({ htmlDefaultView: v as HtmlDefaultView })}
            />
          </Section>
        </SetGroup>
        <SetGroup title="Workspace">
          {!isBrowserShell() && <FileManagerSetting />}
          <Section title="Changes view">
            <SelectField
              ariaLabel="Changes view"
              value={settings.changesView}
              options={[
                { value: 'all', label: 'All repos' },
                { value: 'active', label: 'Active repo' },
              ]}
              onChange={(v) => onSetChangesView(v as ChangesViewMode)}
            />
          </Section>
        </SetGroup>
        {isBrowserShell() && <SetupSuggestions />}
        <ResetSection serverConnected={serverConnected} />
      </div>
    </>
  );
}

function ResetSection({ serverConnected }: { serverConnected: boolean }) {
  const { resetAll, resetLayout } = useSettings();
  return (
    <SetGroup title="Reset">
      <Section title="Reset layout" hint="Panel positions, widths and sidebar">
        <ConfirmButton label="Reset layout" onConfirm={resetLayout} />
      </Section>
      <Section
        title="Reset all settings"
        hint="Theme, fonts, shortcuts, layout and the rest. Keeps agent permissions and this computer’s name"
      >
        <ConfirmButton label="Reset all" danger disabled={!serverConnected} onConfirm={resetAll} />
      </Section>
      {!serverConnected && (
        <p className="settools__hint">Connect to Conduit to reset server settings.</p>
      )}
    </SetGroup>
  );
}
