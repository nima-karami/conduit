import type { AppSettings } from '@conduit/workspace/settings';
import { useEffect, useState } from 'react';
import { editorComboFromEvent, validateEditorCombo } from '../editor/editor-combo';
import {
  type Conflict,
  canonicalCombo,
  findConflicts,
  type MonacoDefaultBinding,
  navOverride,
} from '../navigation/nav-keybindings';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import {
  comboFromEvent,
  effectiveCombo,
  formatCombo,
  isMac,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  shortcutKeycaps,
} from '../shortcuts';
import { SettingTitle } from './rows';
import type { SettingGroup, SettingRow } from './setting-groups';
import { SettingGroups } from './setting-groups';

const GROUPS = [
  [
    'Agents',
    [
      'nextSession',
      'previousSession',
      'lastSession',
      'newSession',
      'newWindow',
      'openShell',
      'reopenLastSession',
      'openSoonestRequest',
    ],
  ],
  [
    'Go to and layout',
    [
      'openSearch',
      'openCommands',
      'focusSessions',
      'focusEditor',
      'navBack',
      'navForward',
      'switchView',
      'navNextTab',
      'navPrevTab',
      'navGoToTab',
      'navFocusTerminal',
      'toggleSidebar',
      'toggleExplorer',
      'splitEditorRight',
      'moveTabNextGroup',
      'moveTabPrevGroup',
      'focusLeftGroup',
      'focusRightGroup',
      'openSettings',
    ],
  ],
  [
    'Editor and code',
    [
      'save',
      'closeTab',
      'reopenClosedTab',
      'nextChange',
      'prevChange',
      'toggleWordWrap',
      'toggleHtmlView',
      'goToDefinition',
      'goToImplementation',
      'goToReferences',
      'editorZoomIn',
      'editorZoomOut',
      'editorZoomReset',
    ],
  ],
  ['Files', ['openReview', 'openGlobalSearch', 'openGitHistory', 'undo', 'redo']],
] as const;

/** Joins the overlay stack as a popover for as long as a shortcut is being recorded, so Escape
 *  cancels the recording without the Settings modal itself seeing it (spec 2026-09-07-overlay-
 *  layers §2.2: the recorder used to beat the modal's own Escape by registering capture-phase). */
function RecorderEscape({ onCancel }: { onCancel: () => void }) {
  useOverlayEntry('popover', onCancel);
  return null;
}

function clashDescription(action: ShortcutAction, clashes: readonly Conflict[]): string {
  if (!clashes.length) return '';
  const details = clashes.map((clash) => {
    if (clash.kind !== 'app') return `Shadows ${clash.label} in the editor`;
    if (action.scope === 'editor' && !clash.editorScoped)
      return `Overrides ${clash.label} while editing`;
    return `Also ${clash.label}`;
  });
  return `Shortcut clash. ${details.join('. ')}.`;
}

export function useShortcutSettings({
  settings,
  update,
  showing,
}: {
  showing: boolean;
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
}) {
  const [recording, setRecording] = useState<string | null>(null);
  // Why the last keypress on an editor row was refused; cleared whenever recording ends or moves.
  const [refusal, setRefusal] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const overrides = settings.shortcuts;
  const [monacoDefaults, setMonacoDefaults] = useState<readonly MonacoDefaultBinding[]>([]);
  // Loaded on demand so the Settings modal's module graph stays free of the Monaco adapter (and
  // monaco itself); in the app bundle it resolves at once.
  useEffect(() => {
    if (!showing && !recording) return;
    let live = true;
    import('../monaco/monaco-nav-keybindings')
      .then((m) => {
        if (live) setMonacoDefaults(m.readMonacoDefaultBindings());
      })
      .catch((err) => console.error('Shortcuts: reading Monaco default keybindings failed', err));
    return () => {
      live = false;
    };
  }, [showing, recording]);

  const startRecording = (a: ShortcutAction) => {
    setRecording(a.id);
    setRefusal(null);
    setAnnouncement(`Recording shortcut for ${a.description}. Press keys, Escape to cancel.`);
  };
  const stopRecording = () => {
    setRecording(null);
    setRefusal(null);
  };

  // While recording, capture the next real combo and save it as an override. Escape cancels via
  // the overlay stack instead (RecorderEscape below): `stopPropagation` doesn't stop a SIBLING
  // listener on the same target (only `stopImmediatePropagation` would), so this listener must
  // still ignore Escape itself or it would record "Escape" as the combo.
  useEffect(() => {
    if (!recording) return;
    const action = SHORTCUT_ACTIONS.find((a) => a.id === recording);
    if (!action) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
      const editor = action.scope === 'editor';
      const combo = editor ? editorComboFromEvent(e, isMac) : comboFromEvent(e);
      if (!combo) return;
      const reason = editor ? validateEditorCombo(combo) : null;
      if (reason) {
        setRefusal(reason);
        setAnnouncement(reason);
        return;
      }
      const next = { ...overrides };
      // Recording the editor default is a reset, so Reset never shows for a no-op override.
      if (editor && canonicalCombo(combo) === canonicalCombo(action.defaultCombo))
        delete next[action.id];
      else next[action.id] = combo;
      update({ shortcuts: next });
      setRecording(null);
      setRefusal(null);
      const clash = clashDescription(action, findConflicts(action.id, next, monacoDefaults));
      setAnnouncement(
        [`${action.description} set to ${formatCombo(combo)}.`, clash].filter(Boolean).join(' '),
      );
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, overrides, update, monacoDefaults]);

  const comboFor = (id: string) => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
    if (!action) throw new Error(`Unknown shortcut action: ${id}`);
    return effectiveCombo(action, overrides);
  };
  const overridden = (a: ShortcutAction) =>
    a.scope === 'editor' ? navOverride(a, overrides) !== undefined : !!overrides[a.id];
  const reset = (a: ShortcutAction) => {
    const next = { ...overrides };
    delete next[a.id];
    update({ shortcuts: next });
    setAnnouncement(`${a.description} reset to ${formatCombo(a.defaultCombo)}`);
  };

  function renderKey(s: ShortcutAction, description: string) {
    const combo = comboFor(s.id);
    const active = recording === s.id;
    return (
      <span className="shortcuts__keys">
        <button
          type="button"
          className={active || combo ? 'shortcuts__binding' : 'btn btn--sm'}
          aria-label={`Record shortcut for ${s.description}`}
          aria-description={[formatCombo(combo), description].filter(Boolean).join(' ')}
          aria-pressed={active}
          onBlur={() => {
            if (recording === s.id) stopRecording();
          }}
          onClick={() => startRecording(s)}
        >
          {active ? (
            <span className="shortcuts__keycap">Press keys…</span>
          ) : !combo ? (
            'Record'
          ) : (
            shortcutKeycaps(combo).map(({ id, label }) => (
              <kbd key={id} className="shortcuts__keycap">
                {label}
              </kbd>
            ))
          )}
        </button>
        {overridden(s) && (
          <button
            type="button"
            className="btn btn--sm"
            aria-label={`Reset ${s.description} to ${formatCombo(s.defaultCombo)}`}
            onClick={() => reset(s)}
          >
            Reset
          </button>
        )}
      </span>
    );
  }

  function row(s: ShortcutAction): SettingRow {
    const clashes = findConflicts(s.id, overrides, monacoDefaults);
    const other = SHORTCUT_ACTIONS.find(({ id }) => id === `${s.id}Page`);
    const otherClashes = other ? findConflicts(other.id, overrides, monacoDefaults) : [];
    const description = clashDescription(s, clashes);
    const otherDescription = other ? clashDescription(other, otherClashes) : '';
    const distinctClashes = [
      ...new Map([...clashes, ...otherClashes].map((clash) => [clash.label, clash])).values(),
    ];
    const first = distinctClashes[0];
    const more = distinctClashes.length - 1;
    return {
      name: s.description,
      words: [
        formatCombo(comboFor(s.id)),
        ...(other ? [other.description, formatCombo(comboFor(other.id))] : []),
      ],
      whole: true,
      control: (
        <div className="shortcuts__row" key={s.id} data-setting={s.description} tabIndex={-1}>
          <span className="shortcuts__desc">
            <span className="set__title">
              <SettingTitle title={s.description} />
              {first && <span className="shortcuts__clash-dot" aria-hidden="true" />}
            </span>
            {first && (
              <span
                className="shortcuts__note shortcuts__clash"
                title={[description, otherDescription].filter(Boolean).join(' ')}
              >
                {first.kind === 'app'
                  ? `Also ${first.label}`
                  : `Shadows ${first.label} in the editor`}
                {more > 0 && (
                  <>
                    <span aria-hidden="true"> +{more}</span>
                    <span className="sr-only"> and {more} more</span>
                  </>
                )}
              </span>
            )}
            {s.id === 'navFocusTerminal' && (
              <span className="shortcuts__note">
                Moves focus out of or back into the terminal. An exit shortcut is always required.
              </span>
            )}
            {s.scope === 'editor' &&
              recording !== s.id &&
              validateEditorCombo(comboFor(s.id)) !== null && (
                <span className="shortcuts__note">Can't be bound in the editor</span>
              )}
            {recording === s.id && refusal && (
              <span className="shortcuts__note shortcuts__note--refusal">{refusal}</span>
            )}
          </span>
          <div className="shortcuts__bindings">
            {renderKey(s, description)}
            {other && renderKey(other, otherDescription)}
          </div>
        </div>
      ),
    };
  }

  const actions = new Map(SHORTCUT_ACTIONS.map((action) => [action.id, action]));
  const rows = GROUPS.map(
    ([title, ids]): SettingGroup => ({
      title,
      rows: ids.flatMap((id) => {
        const action = actions.get(id);
        return action ? [row(action)] : [];
      }),
    }),
  );
  const listed = new Set<string>(GROUPS.flatMap(([, ids]) => [...ids]));
  const remaining = SHORTCUT_ACTIONS.filter(
    ({ id }) => !listed.has(id) && id !== 'navPrevTabPage' && id !== 'navNextTabPage',
  );
  if (remaining.length) rows.push({ title: 'More shortcuts', rows: remaining.map(row) });

  return {
    rows,
    reset() {
      stopRecording();
      update({ shortcuts: {} });
      setAnnouncement('All shortcuts reset');
    },
    overlay: (
      <>
        {recording && <RecorderEscape onCancel={stopRecording} />}
        <div className="sr-only" aria-live="polite">
          {announcement}
        </div>
      </>
    ),
  };
}

export function ShortcutsTab({ rows, reset }: ReturnType<typeof useShortcutSettings>) {
  const [filter, setFilter] = useState('');
  const [armed, setArmed] = useState(false);
  const wanted = filter.trim().toLowerCase();
  const filtered = rows
    .map((group) => ({
      ...group,
      rows: group.rows.filter(
        (row) =>
          row &&
          [row.name, ...(row.words ?? [])].some((value) => value.toLowerCase().includes(wanted)),
      ),
    }))
    .filter((group) => group.rows.length !== 0);
  return (
    <div className="shortcuts shortcuts-page">
      <div className="shortcuts-page__toolbar">
        <input
          className="ns-input"
          aria-label="Filter shortcuts"
          placeholder="Filter"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
        <button
          type="button"
          className="btn btn--sm"
          onBlur={() => setArmed(false)}
          onClick={() => {
            if (armed) reset();
            setArmed(!armed);
          }}
        >
          {armed ? 'Reset all shortcuts?' : 'Reset all'}
        </button>
      </div>
      <SettingGroups columns={filtered.length > 0 ? [filtered] : []} />
      {filtered.length === 0 && <p role="status">No shortcuts found</p>}
    </div>
  );
}
