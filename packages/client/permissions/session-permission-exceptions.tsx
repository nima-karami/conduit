import type {
  Assignment,
  Decision,
  Exception,
  Profile,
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
import type { Session } from '@conduit/workspace/types';
import { useId, useState } from 'react';
import { SelectField } from '../components/select-field';
import { ROLES_STR } from './permissions-strings';

const DECISION_LABEL = ROLES_STR.decision;

export function describeExceptionScope(scope: Scope, spaceName?: (id: string) => string): string {
  switch (scope.kind) {
    case 'anywhere':
      return 'Anywhere';
    case 'space':
      return spaceName?.(scope.projectId) ?? `Space ${scope.projectId}`;
    case 'folder':
      return `Folder ${scope.path}`;
    case 'path':
      return `Path ${scope.path}`;
    case 'session':
      return `Session ${scope.sessionId}`;
  }
}

export function SessionPermissionExceptions({
  session,
  assignment,
  disabled,
  onChange,
}: {
  session: Session;
  assignment: Assignment;
  disabled: boolean;
  onChange(assignment: Assignment): void;
}) {
  const id = useId();
  const update = (exceptions: Exception[]) => onChange({ ...assignment, exceptions });
  const seen = new Map<string, number>();
  const entries = assignment.exceptions.map((exception, index) => {
    const signature = JSON.stringify(exception);
    const count = seen.get(signature) ?? 0;
    seen.set(signature, count + 1);
    return { exception, index, key: `${signature}:${count}` };
  });
  const targets = (held: Scope) =>
    [
      { kind: 'anywhere' } as Scope,
      { kind: 'session', sessionId: session.id } as Scope,
      ...(session.projectId ? [{ kind: 'space' as const, projectId: session.projectId }] : []),
      held,
    ].filter(
      (choice, at, all) =>
        all.findIndex((item) => JSON.stringify(item) === JSON.stringify(choice)) === at,
    );
  return (
    <section className="session-permissions__section" aria-labelledby={`${id}-title`}>
      <h3 className="session-permissions__heading" id={`${id}-title`}>
        Exceptions · {assignment.exceptions.length || 'none'}
      </h3>
      {entries.map(({ exception, index, key }) => (
        <div className="session-permissions__exception" key={key}>
          <span>
            {exception.tool} · {describeExceptionScope(exception.scope)} ·{' '}
            {Object.entries(exception.rule)
              .map(([field, value]) => `${field}: ${value}`)
              .join(', ')}
          </span>
          <label htmlFor={`${id}-${key}-target`} className="permissions-field">
            Target
            <SelectField
              id={`${id}-${key}-target`}
              ariaLabel="Target"
              disabled={disabled}
              value={JSON.stringify(exception.scope)}
              options={targets(exception.scope).map((choice) => ({
                value: JSON.stringify(choice),
                label: describeExceptionScope(choice),
              }))}
              onChange={(picked) => {
                const selected = targets(exception.scope).find(
                  (choice) => JSON.stringify(choice) === picked,
                );
                if (selected)
                  update(
                    assignment.exceptions.map((entry, at) =>
                      at === index ? { ...entry, scope: selected } : entry,
                    ),
                  );
              }}
            />
          </label>
          <label htmlFor={`${id}-${key}-decision`} className="permissions-field">
            Decision
            <SelectField
              id={`${id}-${key}-decision`}
              ariaLabel="Decision"
              value={exception.rule.decision ?? ''}
              options={[
                { value: '', label: 'Use role' },
                { value: 'allow', label: 'Allow' },
                { value: 'ask', label: 'Ask' },
                { value: 'deny', label: 'Deny' },
              ]}
              disabled={disabled}
              onChange={(value) => {
                const exceptions = assignment.exceptions.map((entry, at) => {
                  if (at !== index) return entry;
                  const rule = { ...entry.rule };
                  if (value === '') delete rule.decision;
                  else if (value === 'allow' || value === 'ask' || value === 'deny')
                    rule.decision = value;
                  return { ...entry, rule };
                });
                update(exceptions);
              }}
            />
          </label>
          {(['when', 'reach', 'move'] as const)
            .filter((field) => TOOL_SPECS[exception.tool].fields.includes(field))
            .map((field) => {
              const choices =
                field === 'when'
                  ? WHEN_VALUES
                  : field === 'reach'
                    ? (TOOL_SPECS[exception.tool].reach ?? REACH_VALUES)
                    : MOVE_VALUES;
              return (
                <label htmlFor={`${id}-${key}-${field}`} key={field} className="permissions-field">
                  {field}
                  <SelectField
                    id={`${id}-${key}-${field}`}
                    ariaLabel={field}
                    value={exception.rule[field] ?? ''}
                    options={[
                      { value: '', label: 'Use role' },
                      ...choices.map((value) => ({ value, label: value })),
                    ]}
                    disabled={disabled}
                    onChange={(value) => {
                      update(
                        assignment.exceptions.map((entry, at) => {
                          if (at !== index) return entry;
                          const rule = { ...entry.rule };
                          if (value === '') delete rule[field];
                          else if (field === 'when' && (value === 'viewing' || value === 'always'))
                            rule.when = value;
                          else if (
                            field === 'reach' &&
                            (value === 'self' ||
                              value === 'opened' ||
                              value === 'window' ||
                              value === 'any')
                          )
                            rule.reach = value;
                          else if (field === 'move' && (value === 'yes' || value === 'no'))
                            rule.move = value;
                          return { ...entry, rule };
                        }),
                      );
                    }}
                  />
                </label>
              );
            })}
          <button
            type="button"
            className="btn btn--sm"
            disabled={disabled}
            aria-label={`Remove exception ${index + 1}: ${exception.tool}`}
            onClick={() => update(assignment.exceptions.filter((_, at) => at !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <SessionPermissionAddChange
        session={session}
        disabled={disabled}
        onAdd={(entry) => update([...assignment.exceptions, entry])}
      />
    </section>
  );
}

export function SessionPermissionAddChange({
  session,
  disabled,
  role,
  onAdd,
  onCancel,
}: {
  session: Session;
  disabled: boolean;
  role?: Profile;
  onAdd(entry: Exception): void;
  onCancel?(): void;
}) {
  const id = useId();
  const [tool, setTool] = useState<ToolName>('send_input');
  const [decision, setDecision] = useState<Decision>('ask');
  const [scopeKind, setScopeKind] = useState<Scope['kind']>('anywhere');
  const [path, setPath] = useState(session.home ?? '');
  const scope: Scope | null =
    scopeKind === 'anywhere'
      ? { kind: 'anywhere' }
      : scopeKind === 'session'
        ? { kind: 'session', sessionId: session.id }
        : scopeKind === 'space'
          ? session.projectId
            ? { kind: 'space', projectId: session.projectId }
            : null
          : path.trim()
            ? { kind: scopeKind, path: path.trim() }
            : null;
  return (
    <fieldset className="permissions-add-change" disabled={disabled}>
      <legend className="session-permissions__heading">Add a change</legend>
      <label htmlFor={`${id}-tool`} className="permissions-add-change__field">
        Tool
        <SelectField
          id={`${id}-tool`}
          ariaLabel="Tool"
          value={tool}
          options={TOOL_NAMES.map((name) => ({ value: name, label: name }))}
          onChange={(picked) => {
            const selected = TOOL_NAMES.find((name) => name === picked);
            if (selected) setTool(selected);
          }}
        />
      </label>
      <div className="permissions-add-change__decision" role="radiogroup" aria-label="This agent">
        {(['allow', 'ask', 'deny'] as const).map((option) => (
          <label key={option}>
            <input
              type="radio"
              name={id}
              value={option}
              checked={decision === option}
              onChange={() => setDecision(option)}
            />
            {option === 'allow' ? 'Allow' : option === 'ask' ? 'Ask' : 'Deny'}
          </label>
        ))}
        {role && (
          <span>
            {role.name} says {DECISION_LABEL[role.rules[tool].decision]}
          </span>
        )}
      </div>
      <label htmlFor={`${id}-where`} className="permissions-add-change__field">
        Where
        <SelectField
          id={`${id}-where`}
          ariaLabel="Where"
          value={scopeKind}
          options={[
            { value: 'anywhere', label: 'Anywhere' },
            { value: 'session', label: 'This session' },
            ...(session.projectId ? [{ value: 'space', label: 'This space' }] : []),
            { value: 'folder', label: 'Folder' },
            { value: 'path', label: 'Exact path' },
          ]}
          onChange={(selected) => setScopeKind(selected as Scope['kind'])}
        />
      </label>
      {(scopeKind === 'folder' || scopeKind === 'path') && (
        <label className="permissions-add-change__field">
          Path
          <input
            className="modal__input"
            value={path}
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
      )}
      <div className="permissions-add-change__actions">
        {onCancel && (
          <button type="button" className="btn btn--sm" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={!scope}
          onClick={() => {
            if (scope) onAdd({ tool, scope, rule: { decision } });
          }}
        >
          Add change
        </button>
      </div>
    </fieldset>
  );
}
