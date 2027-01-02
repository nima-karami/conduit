import type { Decision, Profile, ToolRule } from '@conduit/workspace/conduit-mcp/policy-types';
import {
  MOVE_VALUES,
  TOOL_GROUPS,
  TOOL_NAMES,
  TOOL_SPECS,
  type ToolName,
  WHEN_VALUES,
} from '@conduit/workspace/conduit-mcp/tool-policy';
import { useEffect, useRef, useState } from 'react';
import { Segmented } from '../components/segmented';
import { SelectField } from '../components/select-field';
import { Toggle } from '../components/toggle';
import { IconChevron, IconSliders } from '../icons';
import { LibraryRoleAccess } from '../library/library-role-access';
import { useSavedField } from '../settings/rows';
import { groupCounts, groupState, groupText } from './permissions-role-summary';
import { ROLES_STR, TOOLS_STR } from './permissions-strings';

const decisions: { id: Decision; label: string }[] = (['allow', 'ask', 'deny'] as const).map(
  (decision) => ({ id: decision, label: ROLES_STR.decision[decision] }),
);
const claudeModes = ['unset', 'plan', 'acceptEdits'] as const;
const codexModes = ['unset', 'read-only', 'workspace-write'] as const;
const modeOptions = {
  unset: 'Use CLI default',
  plan: 'Plan',
  acceptEdits: 'Accept edits',
  'read-only': 'Read only',
  'workspace-write': 'Workspace write',
};
const access = { allow: 'on', ask: 'ask', deny: 'off' } as const;
const defaultModes = { claude: 'unset', codex: 'unset' } as const;

export function RolePage({
  profile,
  usage,
  unsaved,
  readOnly,
  libraryHere,
  onBack,
  onShowAgents,
  onDuplicate,
  onDelete,
  onChange,
  onOpenLibrary,
}: {
  profile: Profile;
  usage: number;
  unsaved: boolean;
  readOnly: boolean;
  libraryHere: boolean;
  onBack(): void;
  onShowAgents(): void;
  onDuplicate(): void;
  onDelete(): void;
  onChange(profile: Profile): boolean;
  onOpenLibrary?(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const nameField = useSavedField({
    value: profile.name,
    failed: 'Could not stage the role name.',
    save: (name) => name.length > 0 && onChange({ ...profile, name }),
  });
  const disabled = readOnly || profile.builtIn;
  const [wide] = useState(() => !window.matchMedia?.('(max-width: 1099px)')?.matches);
  const [options, setOptions] = useState<ReadonlySet<ToolName>>(() => new Set());
  const modes = profile.nativeModes ?? defaultModes;
  useEffect(() => heading.current?.focus(), []);
  const patch = (tool: ToolName, value: Partial<ToolRule>) =>
    onChange({
      ...profile,
      rules: { ...profile.rules, [tool]: { ...profile.rules[tool], ...value } },
    });
  const toolGroup = ({ group, tools }: (typeof TOOL_GROUPS)[number]) => {
    const counts = groupCounts(profile, tools);
    return (
      <details key={group} className="permission-role-group" open={wide}>
        <summary>
          <IconChevron size={12} />
          <strong>{TOOLS_STR.group[group]}</strong>
          <span className="permissions-editor__counts">
            {groupText(counts)} <b>{ROLES_STR.pill[groupState(counts)]}</b>
          </span>
        </summary>
        {tools.map((tool) => {
          const rule = profile.rules[tool];
          const spec = TOOL_SPECS[tool];
          return (
            <div className="permission-role-rule" key={tool}>
              <div className="permission-role-line">
                <code>{tool}</code>
                {(rule.reach || rule.move || rule.when) && (
                  <button
                    type="button"
                    className="iconbtn permission-role-tool-options"
                    aria-label={`Options for ${tool}`}
                    aria-expanded={options.has(tool)}
                    onClick={() =>
                      setOptions((current) => {
                        const next = new Set(current);
                        if (next.has(tool)) next.delete(tool);
                        else next.add(tool);
                        return next;
                      })
                    }
                  >
                    <IconSliders size={14} />
                  </button>
                )}
                {profile.builtIn ? (
                  <span>{ROLES_STR.decision[rule.decision]}</span>
                ) : (
                  <Segmented
                    label={`${tool} decision`}
                    value={rule.decision}
                    options={decisions.filter(({ id }) => spec.access.includes(access[id]))}
                    disabled={disabled}
                    onChange={(decision) => patch(tool, { decision })}
                  />
                )}
              </div>
              {options.has(tool) && (
                <div className="permission-role-options">
                  {rule.when && (
                    <label className="permission-role-line">
                      {ROLES_STR.screenCondition}
                      <SelectField
                        ariaLabel={`${tool} screen condition`}
                        value={rule.when}
                        options={WHEN_VALUES.map((value) => ({
                          value,
                          label: TOOLS_STR.when[value],
                        }))}
                        disabled={disabled}
                        onChange={(value) => {
                          const when = WHEN_VALUES.find((option) => option === value);
                          if (when) patch(tool, { when });
                        }}
                      />
                    </label>
                  )}
                  {rule.reach && (
                    <label className="permission-role-line">
                      Reach
                      <SelectField
                        ariaLabel={`${tool} reach`}
                        value={rule.reach}
                        options={(spec.reach ?? []).map((value) => ({
                          value,
                          label: TOOLS_STR.reach[value],
                        }))}
                        disabled={disabled}
                        onChange={(value) => {
                          const reach = spec.reach?.find((option) => option === value);
                          if (reach) patch(tool, { reach });
                        }}
                      />
                    </label>
                  )}
                  {rule.move && (
                    <label className="permission-role-line">
                      Move
                      <SelectField
                        ariaLabel={`${tool} move`}
                        value={rule.move}
                        options={MOVE_VALUES.map((value) => ({
                          value,
                          label: TOOLS_STR.move[value],
                        }))}
                        disabled={disabled}
                        onChange={(value) => {
                          const move = MOVE_VALUES.find((option) => option === value);
                          if (move) patch(tool, { move });
                        }}
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </details>
    );
  };

  return (
    <section className="permission-role-page" aria-label={profile.name}>
      <header className="permission-role-heading">
        <button type="button" className="iconbtn" aria-label="Back to roles" onClick={onBack}>
          <IconChevron size={14} className="permission-role-back" />
        </button>
        <h2 tabIndex={-1} ref={heading}>
          {profile.name}
        </h2>
        <small className="permission-role-badge">
          {profile.builtIn ? 'Built-in' : unsaved ? 'New' : 'Custom'}
        </small>
        {!unsaved && (
          <div className="permission-role-heading__actions">
            {!profile.builtIn && (
              <button
                className="btn btn--sm btn--danger"
                type="button"
                disabled={disabled}
                onClick={onDelete}
              >
                Delete
              </button>
            )}
            <button
              type="button"
              className={profile.builtIn ? 'btn btn--sm btn--primary' : 'btn btn--sm'}
              disabled={readOnly}
              onClick={onDuplicate}
            >
              {profile.builtIn ? 'Duplicate role' : 'Duplicate'}
            </button>
          </div>
        )}
      </header>
      <div className="permission-role-columns">
        <div>
          {!profile.builtIn && (
            <label className="permission-role-line">
              <strong>Name</strong>
              <input
                {...nameField}
                maxLength={80}
                disabled={disabled}
                data-field-escape={nameField.value !== profile.name || undefined}
              />
            </label>
          )}
          <div className="permission-role-line">
            {usage === 0
              ? 'Used by no agent'
              : `Used by ${usage} ${usage === 1 ? 'agent' : 'agents'}`}
            {usage > 0 && (
              <button type="button" className="btn btn--sm" onClick={onShowAgents}>
                Show
              </button>
            )}
          </div>
          {libraryHere &&
            (unsaved ? (
              <p>Library collections can be changed after this role is applied.</p>
            ) : (
              <LibraryRoleAccess
                compact
                role={profile}
                disabled={readOnly}
                onOpenLibrary={onOpenLibrary}
              />
            ))}
          {TOOL_GROUPS.slice(0, 3).map(toolGroup)}
        </div>
        <div>
          {TOOL_GROUPS.slice(3).map(toolGroup)}
          <details className="permission-role-group">
            <summary>
              <IconChevron size={12} />
              <strong>More options</strong>
            </summary>
            <div className="permission-role-line">
              <strong>Screen condition</strong>
              <Toggle
                ariaLabel="On-screen only"
                disabled={disabled}
                value={Object.values(profile.rules)
                  .filter(({ when }) => when !== null)
                  .every(({ when }) => when === 'viewing')}
                onChange={(enabled) =>
                  onChange({
                    ...profile,
                    rules: TOOL_NAMES.reduce(
                      (rules, tool) => {
                        const rule = rules[tool];
                        if (rule.when !== null)
                          rules[tool] = { ...rule, when: enabled ? 'viewing' : 'always' };
                        return rules;
                      },
                      { ...profile.rules },
                    ),
                  })
                }
              />
            </div>
            <div className="permission-role-line">
              <strong>Claude</strong>
              <SelectField
                ariaLabel="Claude mode at launch"
                value={modes.claude}
                disabled={disabled}
                options={claudeModes.map((value) => ({ value, label: modeOptions[value] }))}
                onChange={(value) => {
                  const claude = claudeModes.find((option) => option === value);
                  if (claude) onChange({ ...profile, nativeModes: { ...modes, claude } });
                }}
              />
            </div>
            <div className="permission-role-line">
              <strong>Codex</strong>
              <SelectField
                ariaLabel="Codex mode at launch"
                value={modes.codex}
                disabled={disabled}
                options={codexModes.map((value) => ({ value, label: modeOptions[value] }))}
                onChange={(value) => {
                  const codex = codexModes.find((option) => option === value);
                  if (codex) onChange({ ...profile, nativeModes: { ...modes, codex } });
                }}
              />
            </div>
            {unsaved && (
              <div className="permission-role-line">
                <button
                  type="button"
                  className="btn btn--sm btn--danger"
                  disabled={disabled}
                  onClick={onDelete}
                >
                  Discard new role
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={readOnly}
                  onClick={onDuplicate}
                >
                  Duplicate
                </button>
              </div>
            )}
          </details>
        </div>
      </div>
    </section>
  );
}
