import type { AppSettings } from '@conduit/workspace/settings';
import { AUTO_SAVE_MODES } from '@conduit/workspace/settings';
import type { FileManagerStatus } from '@conduit/workspace/workbench/os-integration/status';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import {
  browserNotificationState,
  fileManagerIntegration,
  subscribeBrowserNotifications,
  toggleBrowserNotifications,
} from '../../bridge';
import { SelectField } from '../../components/select-field';
import { Toggle } from '../../components/toggle';
import { AUTO_SAVE_COPY } from '../../editor/auto-save-copy';
import { CHROME_STR } from '../../shell/chrome-strings';
import { Section } from '../rows';
import type { SettingGroup } from '../setting-groups';

function FileManagerSetting({ name }: { name: string }) {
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
    <Section id={id} title={name} status={error || notice}>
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

const NOTIFICATIONS = 'Notify me when an agent finishes or needs me';

function Notifications({ value, onChange }: { value: boolean; onChange(value: boolean): void }) {
  const notification = useSyncExternalStore(
    subscribeBrowserNotifications,
    browserNotificationState,
  );
  return (
    <Section
      title={NOTIFICATIONS}
      status={
        notification !== undefined && (
          <span className="set__notification-status" role="status">
            {notification === 'blocked' ? CHROME_STR.settings.notificationsBlocked : ''}
          </span>
        )
      }
    >
      <Toggle
        value={notification === undefined ? value : notification === 'on'}
        onChange={(next) =>
          notification === undefined ? onChange(next) : void toggleBrowserNotifications()
        }
      />
    </Section>
  );
}

export function generalGroups({
  settings,
  update,
  resetAll,
  desktop,
  phone,
  mac,
  serverConnected,
}: {
  settings: AppSettings;
  update(patch: Partial<AppSettings>): void;
  resetAll(): void;
  desktop: boolean;
  phone: boolean;
  mac: boolean;
  serverConnected: boolean;
}): SettingGroup[][] {
  const windows = !mac && /Windows/i.test(navigator.userAgent);
  const fileManager = mac ? 'Finder' : windows ? 'Explorer' : 'the file manager';
  const sessions: SettingGroup = {
    title: 'Sessions',
    rows: [
      {
        name: 'Switch to a new session',
        words: ['auto-switch'],
        control: (
          <Toggle
            value={settings.autoSwitchSession}
            onChange={(autoSwitchSession) => update({ autoSwitchSession })}
          />
        ),
      },
      {
        name: 'Confirm before closing a running session',
        control: (
          <Toggle
            value={settings.confirmCloseRunning}
            onChange={(confirmCloseRunning) => update({ confirmCloseRunning })}
          />
        ),
      },
      desktop && {
        name: `Ask where to open files from ${fileManager}`,
        words: ['OS', 'Finder', 'Explorer', 'file manager'],
        control: (
          <Toggle value={settings.askOsOpen} onChange={(askOsOpen) => update({ askOsOpen })} />
        ),
      },
      desktop &&
        !mac && {
          name: '“Open in Conduit” in the right-click menu',
          words: ['file manager'],
          control: <FileManagerSetting name="“Open in Conduit” in the right-click menu" />,
          whole: true,
        },
    ],
  };
  const notifications: SettingGroup = {
    title: 'Notifications',
    rows: [
      {
        name: NOTIFICATIONS,
        whole: true,
        words: ['notifications'],
        control: (
          <Notifications
            value={settings.osAttention}
            onChange={(osAttention) => update({ osAttention })}
          />
        ),
      },
      desktop &&
        mac && {
          name: 'Show in menu bar',
          words: ['menu bar icon'],
          control: (
            <Toggle
              ariaLabel="Show in menu bar"
              value={settings.menuBarIcon}
              onChange={(menuBarIcon) => update({ menuBarIcon })}
            />
          ),
        },
    ],
  };
  const editor: SettingGroup = {
    title: 'Editor',
    rows: [
      {
        name: AUTO_SAVE_COPY.settingLabel,
        words: ['autosave'],
        control: (
          <SelectField
            ariaLabel={AUTO_SAVE_COPY.settingLabel}
            value={settings.autoSave}
            options={AUTO_SAVE_MODES.filter(
              (mode) => mode !== 'onWindowChange' || settings.autoSave === mode,
            ).map((mode) => ({ value: mode, label: AUTO_SAVE_COPY.modeLabels[mode] }))}
            onChange={(value) => {
              const autoSave = AUTO_SAVE_MODES.find((mode) => mode === value);
              if (autoSave) update({ autoSave });
            }}
          />
        ),
      },
      !phone && {
        name: 'Minimap',
        control: (
          <Toggle
            value={settings.editorMinimap}
            onChange={(editorMinimap) => update({ editorMinimap })}
          />
        ),
      },
    ],
  };
  const reset: SettingGroup = {
    title: '',
    rows: [
      {
        name: 'All settings',
        words: ['reset all'],
        status: !serverConnected && 'Connect to Conduit to reset settings.',
        control: <ResetAll disabled={!serverConnected} reset={resetAll} />,
      },
    ],
  };
  return desktop && mac
    ? [
        [sessions, notifications],
        [editor, reset],
      ]
    : [[sessions], [notifications, editor, reset]];
}

function ResetAll({ disabled, reset }: { disabled: boolean; reset(): void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className={armed ? 'btn btn--sm btn--danger' : 'btn btn--sm'}
      disabled={disabled}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (armed) reset();
        setArmed(!armed);
      }}
    >
      {armed ? 'Reset all settings?' : 'Reset all'}
    </button>
  );
}
