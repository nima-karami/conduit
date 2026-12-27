import type { Decision, Profile, ToolRule } from '@conduit/workspace/conduit-mcp/policy-types';
import {
  MOVE_VALUES,
  REACH_VALUES,
  TOOL_GROUPS,
  TOOL_NAMES,
  TOOL_SPECS,
  type ToolName,
  WHEN_VALUES,
  type When,
} from '@conduit/workspace/conduit-mcp/tool-policy';
import type { NativeModes } from '@conduit/workspace/contracts/native-launch';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Segmented } from '../components/segmented';
import { SelectField } from '../components/select-field';
import { IconWorking } from '../loading/loading';
import type { PolicySaveResult } from '../messages/use-conduit-mcp';
import { PermissionsDrawer } from './permissions-drawer';
import { groupCounts, groupState, groupText } from './permissions-role-summary';
import { ROLES_STR, TOOLS_STR } from './permissions-strings';
import { useDirty } from './use-dirty';

const SCREEN_HINT =
  'Apply to all tools that support a screen condition. Existing conditions stay unchanged until you choose an option. Other restrictions, including remote access rules, still apply.';
const MODE_HINT = 'Used at the next launch when native mode application is enabled.';

export interface PermissionsProfileEditorProps {
  draft: Profile;
  readOnly: boolean;
  onCancel(): void;
  onSave(candidate: Profile): Promise<PolicySaveResult | null>;
  /** Another machine asks by itself about what an edit takes away, so there is nothing to review first. */
  oneStep?: boolean;
  onDirtyChange?(dirty: boolean): void;
  /** Present for a saved custom role: canvas D4 puts Delete in the editor's footer. */
  onDelete?(): void;
  /** Shown above the form, e.g. the stale-policy alert. */
  notice?: ReactNode;
}

const decisions: readonly { id: Decision; label: string }[] = [
  { id: 'allow', label: 'Allow' },
  { id: 'ask', label: 'Ask' },
  { id: 'deny', label: 'Deny' },
];
const STR = ROLES_STR;
const unsetModes: NativeModes = { claude: 'unset', codex: 'unset' };

/** A disclosure whose body is not rendered while closed, so closed groups add no controls. */
function Disclosure({
  summary,
  defaultOpen = false,
  className,
  children,
}: {
  summary: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details className={className} open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          setOpen((value) => !value);
        }}
      >
        {summary}
      </summary>
      {open && children}
    </details>
  );
}

export function PermissionsProfileEditor({
  draft,
  readOnly,
  onCancel,
  onSave,
  oneStep = false,
  onDirtyChange,
  onDelete,
  notice,
}: PermissionsProfileEditorProps) {
  const [profile, setProfile] = useState<Profile>(() => ({ ...draft, rules: { ...draft.rules } }));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  // Save stays in view while the list above it scrolls, so why it failed can be out of sight.
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const id = useId();
  useDirty(JSON.stringify(profile) !== JSON.stringify(draft), onDirtyChange);
  const disabled = readOnly || pending;
  const applicable = TOOL_NAMES.filter((tool) => TOOL_SPECS[tool].fields.includes('when'));
  const whenValues = new Set(applicable.map((tool) => profile.rules[tool].when));
  const screenValue = whenValues.size === 1 ? [...whenValues][0] : null;

  function updateRule(tool: ToolName, patch: Partial<ToolRule>) {
    setProfile((current) => ({
      ...current,
      rules: { ...current.rules, [tool]: { ...current.rules[tool], ...patch } },
    }));
  }
  function applyWhen(value: When) {
    setProfile((current) => {
      const rules = { ...current.rules };
      for (const tool of applicable) rules[tool] = { ...rules[tool], when: value };
      return { ...current, rules };
    });
  }
  async function save() {
    if (!profile.name.trim()) {
      setError('Enter a role name.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await onSave({ ...profile, name: profile.name.trim() });
      if (!result) setError('The review did not respond. Reload permissions before retrying.');
      else if (!result.ok && result.error === 'no-answer') setError(STR.maybeSaved);
      else if (!result.ok && result.error !== 'canceled')
        setError(
          result.error === 'conflict'
            ? 'Permissions changed while you were editing. Reopen this role and try again.'
            : `Couldn’t save this role (${result.error}).`,
        );
    } catch {
      setError('Couldn’t save this role. Try again.');
    } finally {
      setPending(false);
    }
  }
  const modes = profile.nativeModes ?? unsetModes;
  return (
    <PermissionsDrawer
      title={STR.editor.title(draft.name)}
      hint={STR.editor.appliesEverywhere}
      closeLabel={STR.closeDrawer}
      closeGlyph={STR.closeGlyph}
      onClose={onCancel}
      footer={
        <>
          {onDelete && (
            <button
              className="btn btn--danger permissions-drawer__lead"
              type="button"
              disabled={disabled}
              onClick={onDelete}
            >
              {STR.deleteRole}
            </button>
          )}
          <button className="btn" type="button" disabled={pending} onClick={onCancel}>
            Cancel
          </button>
          <button
            className="btn btn--primary"
            type="button"
            disabled={disabled}
            aria-busy={pending || undefined}
            onClick={save}
          >
            {pending && <IconWorking size={14} />}
            {oneStep ? 'Save' : 'Review and save'}
          </button>
        </>
      }
    >
      <div className="permissions-profile-editor">
        {notice}
        <label htmlFor={`${id}-name`}>Name</label>{' '}
        <input
          id={`${id}-name`}
          className="permissions-profile-editor__name"
          value={profile.name}
          disabled={disabled}
          onChange={(e) => setProfile((current) => ({ ...current, name: e.target.value }))}
        />
        <h3>{STR.editor.decisions}</h3>
        {TOOL_GROUPS.map(({ group, tools }) => {
          const counts = groupCounts(profile, tools);
          const state = groupState(counts);
          return (
            <Disclosure
              key={group}
              defaultOpen={group === 'sessions'}
              summary={
                <>
                  {TOOLS_STR.group[group]}{' '}
                  <span className="permissions-pill" data-state={state}>
                    {STR.pill[state]}
                  </span>{' '}
                  <span className="permissions-editor__counts">{groupText(counts)}</span>
                </>
              }
            >
              {tools.map((tool) => {
                const rule = profile.rules[tool];
                const spec = TOOL_SPECS[tool];
                const hasReach = spec.fields.includes('reach') && rule.reach !== null;
                const hasMove = spec.fields.includes('move') && rule.move !== null;
                const hasWhen = spec.fields.includes('when') && rule.when !== null;
                return (
                  <section className="policyrow" key={tool}>
                    <div className="policyrow__main">
                      <div className="policyrow__label">
                        <code className="policyrow__name">{tool}</code>
                        <span className="policyrow__desc">{TOOLS_STR.description[tool]}</span>
                      </div>
                      <Segmented
                        label={`${tool} decision`}
                        value={rule.decision}
                        options={decisions}
                        disabled={disabled}
                        onChange={(decision) => updateRule(tool, { decision })}
                      />
                    </div>
                    {(hasReach || hasMove || hasWhen) && (
                      <Disclosure summary={STR.moreOptions}>
                        {hasWhen && (
                          <label htmlFor={`${id}-${tool}-when`}>
                            {STR.screenCondition}{' '}
                            <SelectField
                              id={`${id}-${tool}-when`}
                              ariaLabel={TOOLS_STR.fieldAria(tool, STR.screenCondition)}
                              value={rule.when ?? ''}
                              options={WHEN_VALUES.map((value) => ({
                                value,
                                label: TOOLS_STR.when[value],
                              }))}
                              disabled={disabled}
                              onChange={(picked) =>
                                updateRule(tool, {
                                  when: WHEN_VALUES.find((v) => v === picked) ?? rule.when,
                                })
                              }
                            />
                          </label>
                        )}
                        {hasReach && rule.reach !== null && (
                          <label htmlFor={`${id}-${tool}-reach`}>
                            Reach{' '}
                            <SelectField
                              id={`${id}-${tool}-reach`}
                              ariaLabel={TOOLS_STR.fieldAria(tool, TOOLS_STR.fieldLabel.reach)}
                              value={rule.reach}
                              options={(spec.reach ?? []).map((value) => ({
                                value,
                                label: TOOLS_STR.reach[value],
                              }))}
                              disabled={disabled}
                              onChange={(picked) =>
                                updateRule(tool, {
                                  reach: REACH_VALUES.find((v) => v === picked) ?? rule.reach,
                                })
                              }
                            />
                          </label>
                        )}
                        {hasMove && rule.move !== null && (
                          <label htmlFor={`${id}-${tool}-move`}>
                            Move{' '}
                            <SelectField
                              id={`${id}-${tool}-move`}
                              ariaLabel={TOOLS_STR.fieldAria(tool, TOOLS_STR.fieldLabel.move)}
                              value={rule.move}
                              options={MOVE_VALUES.map((value) => ({
                                value,
                                label: TOOLS_STR.move[value],
                              }))}
                              disabled={disabled}
                              onChange={(picked) =>
                                updateRule(tool, {
                                  move: MOVE_VALUES.find((v) => v === picked) ?? rule.move,
                                })
                              }
                            />
                          </label>
                        )}
                      </Disclosure>
                    )}
                  </section>
                );
              })}
            </Disclosure>
          );
        })}
        <fieldset disabled={disabled} aria-describedby={`${id}-screen-hint`}>
          <legend title={SCREEN_HINT}>Screen condition</legend>
          <span id={`${id}-screen-hint`} className="sr-only">
            {SCREEN_HINT}
          </span>
          {screenValue === null && <p>Mixed conditions</p>}
          <label>
            <input
              type="radio"
              name={`${id}-when`}
              checked={screenValue === 'viewing'}
              onChange={() => applyWhen('viewing')}
            />{' '}
            Only while its session is on screen
          </label>
          <label>
            <input
              type="radio"
              name={`${id}-when`}
              checked={screenValue === 'always'}
              onChange={() => applyWhen('always')}
            />{' '}
            Always
          </label>
        </fieldset>
        <fieldset disabled={disabled} aria-describedby={`${id}-mode-hint`}>
          <legend title={MODE_HINT}>Agent’s own mode at launch</legend>
          <span id={`${id}-mode-hint`} className="sr-only">
            {MODE_HINT}
          </span>
          <div className="permissions-fields">
            <span className="permissions-field">
              <label htmlFor={`${id}-claude-mode`}>Claude</label>
              <SelectField
                id={`${id}-claude-mode`}
                ariaLabel="Claude"
                value={modes.claude}
                options={[
                  { value: 'unset', label: 'Use CLI default' },
                  { value: 'plan', label: 'Plan' },
                  { value: 'acceptEdits', label: 'Accept edits' },
                ]}
                onChange={(picked) => {
                  const claude = (['unset', 'plan', 'acceptEdits'] as const).find(
                    (v) => v === picked,
                  );
                  if (claude)
                    setProfile((current) => ({
                      ...current,
                      nativeModes: { ...(current.nativeModes ?? unsetModes), claude },
                    }));
                }}
              />
            </span>
            <span className="permissions-field">
              <label htmlFor={`${id}-codex-mode`}>Codex</label>
              <SelectField
                id={`${id}-codex-mode`}
                ariaLabel="Codex"
                value={modes.codex}
                options={[
                  { value: 'unset', label: 'Use CLI default' },
                  { value: 'read-only', label: 'Read only' },
                  { value: 'workspace-write', label: 'Workspace write' },
                ]}
                onChange={(picked) => {
                  const codex = (['unset', 'read-only', 'workspace-write'] as const).find(
                    (v) => v === picked,
                  );
                  if (codex)
                    setProfile((current) => ({
                      ...current,
                      nativeModes: { ...(current.nativeModes ?? unsetModes), codex },
                    }));
                }}
              />
            </span>
          </div>
        </fieldset>
        {readOnly && <p>Permissions are read-only.</p>}
        {error && (
          <p ref={alert} role="alert">
            {error}
          </p>
        )}
      </div>
    </PermissionsDrawer>
  );
}
