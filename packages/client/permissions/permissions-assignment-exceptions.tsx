import type {
  Assignment,
  Decision,
  Exception,
  Scope,
} from '@conduit/workspace/conduit-mcp/policy-types';
import {
  MOVE_VALUES,
  REACH_VALUES,
  TOOL_NAMES,
  TOOL_SPECS,
  type ToolName,
  WHEN_VALUES,
} from '@conduit/workspace/conduit-mcp/tool-policy';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { SelectField } from '../components/select-field';
import { decisionWords, ruleWords, toolWords } from './permission-words';
import { TOOLS_STR } from './permissions-strings';
import { describeExceptionScope } from './session-permission-exceptions';

function decisionsFor(tool: ToolName): Decision[] {
  return TOOL_SPECS[tool].access.map((access) =>
    access === 'on' ? 'allow' : access === 'off' ? 'deny' : 'ask',
  );
}

function scopeFrom(kind: Scope['kind'], raw: string): Scope | null {
  const value = raw.trim();
  if (kind === 'anywhere') return { kind };
  if (!value) return null;
  if (kind === 'session') return { kind, sessionId: value };
  if (kind === 'space') return { kind, projectId: value };
  if (!/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(value)) return null;
  return { kind, path: value };
}
function scopeValue(scope: Scope): string {
  if (scope.kind === 'session') return scope.sessionId;
  if (scope.kind === 'space') return scope.projectId;
  if (scope.kind === 'folder' || scope.kind === 'path') return scope.path;
  return '';
}
function scopeName(kind: Scope['kind']): string {
  if (kind === 'session') return 'Session ID';
  if (kind === 'space') return 'Space ID';
  return 'Absolute path';
}
const SCOPES: Record<Scope['kind'], string> = {
  anywhere: 'Anywhere',
  space: 'Space',
  session: 'Session',
  folder: 'Folder',
  path: 'Exact path',
};
/** Not a `label` element: it would press the select's button for a click on the word. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="permissions-field">
      <span className="permissions-field__label">{label}</span>
      {children}
    </span>
  );
}
function TargetEditor({
  scope,
  disabled,
  onApply,
}: {
  scope: Scope;
  disabled: boolean;
  onApply: (scope: Scope) => void;
}) {
  const [kind, setKind] = useState<Scope['kind']>(scope.kind);
  const [value, setValue] = useState(scopeValue(scope));
  const candidate = scopeFrom(kind, value);
  return (
    <fieldset className="session-permissions__fieldset" disabled={disabled}>
      <legend className="session-permissions__heading">Target</legend>
      <Field label="Scope">
        <SelectField
          ariaLabel="Scope"
          value={kind}
          disabled={disabled}
          options={Object.entries(SCOPES).map(([value, label]) => ({ value, label }))}
          onChange={(value) => {
            const found = (['anywhere', 'space', 'session', 'folder', 'path'] as const).find(
              (item) => item === value,
            );
            if (found) setKind(found);
          }}
        />
      </Field>
      {kind !== 'anywhere' && (
        <label className="permissions-field">
          {scopeName(kind)}
          <input value={value} onChange={(event) => setValue(event.target.value)} />
        </label>
      )}
      <button
        type="button"
        className="btn btn--sm"
        disabled={!candidate}
        onClick={() => {
          if (candidate) onApply(candidate);
        }}
      >
        Apply target
      </button>
    </fieldset>
  );
}

export function PermissionsAssignmentExceptions({
  assignment,
  spaceName,
  disabled,
  onChange,
}: {
  assignment: Assignment;
  spaceName?(id: string): string;
  disabled: boolean;
  onChange: (draft: Assignment) => void;
}) {
  const [tool, setTool] = useState<ToolName>('open_session');
  const [decision, setDecision] = useState<Decision>('ask');
  const update = (exceptions: Exception[]) => onChange({ ...assignment, exceptions });
  const seen = new Map<string, number>();
  const rows = assignment.exceptions.map((entry, index) => {
    const text = JSON.stringify(entry);
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return { entry, index, key: `${text}:${count}` };
  });
  return (
    <section className="session-permissions__section">
      <h3 className="session-permissions__heading">Exceptions</h3>
      {rows.map(({ entry, index, key }) => (
        <div className="session-permissions__exception" key={key}>
          <p>
            {toolWords(entry.tool)} · {describeExceptionScope(entry.scope, spaceName)}
          </p>
          <TargetEditor
            scope={entry.scope}
            disabled={disabled}
            onApply={(scope) =>
              update(
                assignment.exceptions.map((item, at) => (at === index ? { ...item, scope } : item)),
              )
            }
          />
          <Field label="Decision">
            <SelectField
              ariaLabel="Decision"
              disabled={disabled}
              value={entry.rule.decision ?? ''}
              options={[
                { value: '', label: 'Use role' },
                ...(entry.rule.decision && !decisionsFor(entry.tool).includes(entry.rule.decision)
                  ? [
                      {
                        value: entry.rule.decision,
                        label: `${decisionWords(entry.rule.decision)} (existing)`,
                        disabled: true,
                      },
                    ]
                  : []),
                ...decisionsFor(entry.tool).map((value) => ({
                  value,
                  label: decisionWords(value),
                })),
              ]}
              onChange={(value) => {
                update(
                  assignment.exceptions.map((item, at) => {
                    if (at !== index) return item;
                    const rule = { ...item.rule };
                    if (value === '') delete rule.decision;
                    else if (value === 'allow' || value === 'ask' || value === 'deny')
                      rule.decision = value;
                    return { ...item, rule };
                  }),
                );
              }}
            />
          </Field>
          {(['when', 'reach', 'move'] as const)
            .filter((field) => TOOL_SPECS[entry.tool].fields.includes(field))
            .map((field) => {
              const options =
                field === 'when'
                  ? WHEN_VALUES
                  : field === 'reach'
                    ? (TOOL_SPECS[entry.tool].reach ?? REACH_VALUES)
                    : MOVE_VALUES;
              return (
                <Field key={field} label={TOOLS_STR.fieldLabel[field]}>
                  <SelectField
                    ariaLabel={TOOLS_STR.fieldLabel[field]}
                    value={entry.rule[field] ?? ''}
                    disabled={disabled}
                    options={[
                      { value: '', label: 'Use role' },
                      ...options.map((value) => ({ value, label: ruleWords({ [field]: value }) })),
                    ]}
                    onChange={(value) => {
                      update(
                        assignment.exceptions.map((item, at) => {
                          if (at !== index) return item;
                          const rule = { ...item.rule };
                          if (!value) delete rule[field];
                          else if (field === 'when' && (value === 'viewing' || value === 'always'))
                            rule.when = value;
                          else if (
                            field === 'reach' &&
                            (value === 'self' ||
                              value === 'opened' ||
                              value === 'window' ||
                              value === 'any') &&
                            (TOOL_SPECS[entry.tool].reach ?? REACH_VALUES).includes(value)
                          )
                            rule.reach = value;
                          else if (field === 'move' && (value === 'yes' || value === 'no'))
                            rule.move = value;
                          return { ...item, rule };
                        }),
                      );
                    }}
                  />
                </Field>
              );
            })}
          <button
            type="button"
            className="btn btn--sm"
            disabled={disabled}
            aria-label={`Remove exception ${index + 1}: ${toolWords(entry.tool)}`}
            onClick={() => update(assignment.exceptions.filter((_, at) => at !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <fieldset className="session-permissions__fieldset" disabled={disabled}>
        <legend className="session-permissions__heading">Add exception</legend>
        <Field label="Action">
          <SelectField
            ariaLabel="Action"
            value={tool}
            disabled={disabled}
            options={TOOL_NAMES.map((name) => ({ value: name, label: toolWords(name) }))}
            onChange={(value) => {
              const found = TOOL_NAMES.find((name) => name === value);
              if (found) {
                setTool(found);
                if (!decisionsFor(found).includes(decision)) setDecision(decisionsFor(found)[0]);
              }
            }}
          />
        </Field>
        <Field label="Decision">
          <SelectField
            ariaLabel="Decision"
            value={decision}
            disabled={disabled}
            options={decisionsFor(tool).map((value) => ({ value, label: decisionWords(value) }))}
            onChange={(value) => {
              if (value === 'allow' || value === 'ask' || value === 'deny') setDecision(value);
            }}
          />
        </Field>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() =>
            update([
              ...assignment.exceptions,
              { tool, scope: { kind: 'anywhere' }, rule: { decision } },
            ])
          }
        >
          Add exception
        </button>
      </fieldset>
    </section>
  );
}
