import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import {
  type LauncherDTO,
  type LauncherKind,
  type LaunchRanking,
  MAX_CUSTOM_LAUNCHERS,
} from '@conduit/workspace/launchers';
import { iconForAgent, type ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import type { AgentDefinition } from '@conduit/workspace/types';
import { useEffect, useId, useRef, useState } from 'react';
import { ProgramMark } from '../agent-marks/live-mark';
import { post } from '../bridge';
import { Popover } from '../components/popover';
import { requestHost } from '../host-request';
import { IconCheck, IconChevronDown, IconClose } from '../icons';
import { useSlidingLight } from '../motion/sliding-fill';
import { moveMenuFocus } from '../overlays/menu-focus';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import type { Rect } from '../workbench/menu-position';
import { cliName, DIALOG_STR } from './new-session-strings';
import './new-session.css';

const TAG: Record<LauncherKind, string> = {
  cli: 'PATH',
  shell: 'shell',
  config: 'config',
  custom: 'custom',
};

const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
};

export interface NewSessionAgentProps {
  agents: AgentDefinition[];
  launchers: LauncherDTO[];
  ranking: LaunchRanking;
  selectedId: string;
  onPick: (id: string) => void;
  customCount: number;
  /** Programs this computer lacks and another machine has ready. */
  elsewhere?: readonly string[];
  onPickElsewhere?: (program: string) => void;
}

/** Every launcher on this computer in one list, the most used first. */
export function NewSessionAgent({
  agents,
  launchers,
  ranking,
  selectedId,
  onPick,
  customCount,
  elsewhere = [],
  onPickElsewhere,
}: NewSessionAgentProps) {
  const [menu, setMenu] = useState<Rect | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const valueId = useId();
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.label ?? cliName(id);
  const labelOf = (id: string) => (id === ranking.shellId ? 'Shell' : nameOf(id));
  const kindOf = (id: string) => launchers.find((l) => l.id === id)?.kind;
  const iconOf = (id: string): ResolvedSessionIcon => ({
    type: 'kind',
    kind: elsewhere.includes(id)
      ? (agentIconKindFromText(id) ?? 'terminal')
      : iconForAgent(agents.find((a) => a.id === id)),
  });
  const top = [...ranking.row, ...(ranking.shellId ? [ranking.shellId] : [])];
  // Launchers the ranking doesn't know (an older host sends none) can still be the pick.
  const listed = new Set([...top, ...ranking.more]);
  const more = [
    ...ranking.more,
    ...agents.flatMap((agent) => (listed.has(agent.id) ? [] : [agent.id])),
  ];

  const closeMenu = () => setMenu(null);
  const none = agents.length === 0 && elsewhere.length === 0;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="selectfield ns-agent"
        aria-label={DIALOG_STR.agent}
        aria-describedby={valueId}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        data-launcher={selectedId}
        disabled={none}
        onClick={(e) => (menu ? closeMenu() : setMenu(rectOf(e.currentTarget)))}
      >
        <span className="selectfield__pick">
          {!none && <ProgramMark icon={iconOf(selectedId)} size={18} />}
          <span id={valueId} className="selectfield__value">
            {none ? 'No terminals found' : labelOf(selectedId)}
          </span>
        </span>
        <IconChevronDown size={13} className="selectfield__caret" />
      </button>
      {menu && (
        <AgentMenu
          anchor={menu}
          triggerRef={triggerRef}
          top={top}
          more={more}
          elsewhere={elsewhere}
          selectedId={selectedId}
          labelOf={labelOf}
          titleOf={nameOf}
          kindOf={kindOf}
          iconOf={iconOf}
          atCap={customCount >= MAX_CUSTOM_LAUNCHERS}
          onClose={() => {
            closeMenu();
            triggerRef.current?.focus();
          }}
          onPick={(id) => {
            closeMenu();
            if (elsewhere.includes(id)) onPickElsewhere?.(id);
            else onPick(id);
            triggerRef.current?.focus();
          }}
          onCustom={() => {
            closeMenu();
            setFormOpen(true);
          }}
        />
      )}
      {formOpen && (
        <CustomCommandForm
          onDone={(id) => {
            setFormOpen(false);
            if (id) onPick(id);
            triggerRef.current?.focus();
          }}
        />
      )}
    </>
  );
}

function AgentMenu({
  anchor,
  triggerRef,
  top,
  more,
  elsewhere,
  selectedId,
  labelOf,
  titleOf,
  kindOf,
  iconOf,
  atCap,
  onClose,
  onPick,
  onCustom,
}: {
  anchor: Rect;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  top: string[];
  more: string[];
  elsewhere: readonly string[];
  selectedId: string;
  labelOf: (id: string) => string;
  titleOf: (id: string) => string;
  kindOf: (id: string) => LauncherKind | undefined;
  iconOf: (id: string) => ResolvedSessionIcon;
  atCap: boolean;
  onClose: () => void;
  onPick: (id: string) => void;
  onCustom: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSlidingLight(ref, '.ctxmenu__item');
  useEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>('[aria-checked="true"], [role^="menuitem"]:not(:disabled)')
      ?.focus();
  }, []);
  const row = (id: string) => {
    const kind = kindOf(id);
    const label = labelOf(id);
    return (
      <div key={id} className="ns-more__row">
        <button
          type="button"
          role="menuitemradio"
          aria-checked={id === selectedId}
          className="ctxmenu__item ns-more__item"
          data-launcher={id}
          title={titleOf(id)}
          onClick={() => onPick(id)}
        >
          <ProgramMark icon={iconOf(id)} size={16} />
          <span className="ns-more__label">{label}</span>
          {kind && <span className="ns-more__tag">{TAG[kind]}</span>}
          {id === selectedId && <IconCheck size={14} className="ctxmenu__check" />}
        </button>
        {kind === 'custom' && (
          <button
            type="button"
            className="iconbtn iconbtn--sm ns-more__remove"
            aria-label={`Remove ${label}`}
            title={`Remove ${label}`}
            onClick={() => post({ type: 'launcher:removeCustom', id })}
          >
            <IconClose size={12} />
          </button>
        )}
      </div>
    );
  };
  return (
    <Popover
      ref={ref}
      anchor={anchor}
      align="start"
      width={anchor.right - anchor.left}
      role="menu"
      aria-label={DIALOG_STR.agent}
      className="ctxmenu ns-more-menu"
      triggerRef={triggerRef}
      onClose={onClose}
      onKeyDown={moveMenuFocus}
    >
      <div className="ctxmenu__scroll">
        <div role="group" className="ns-more__top">
          {top.map(row)}
        </div>
        {more.length > 0 && (
          <>
            <div className="ctxmenu__sep" role="separator" />
            <div role="group" className="ns-more__rest">
              {more.map(row)}
            </div>
          </>
        )}
        {elsewhere.length > 0 && (
          <>
            <div className="ctxmenu__sep" role="separator" />
            <div role="group" className="ns-more__elsewhere">
              {elsewhere.map(row)}
            </div>
          </>
        )}
        <div className="ctxmenu__sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="ctxmenu__item ns-more__custom"
          disabled={atCap}
          onClick={onCustom}
        >
          {atCap ? (
            `Custom launcher limit reached (${MAX_CUSTOM_LAUNCHERS})`
          ) : (
            <span>Custom command…</span>
          )}
        </button>
      </div>
    </Popover>
  );
}

type Creation = { ok: true; id?: string } | { ok: false; error: string };
type CreateCommand = (command: string, label: string) => Promise<Creation>;

const addLocalCommand: CreateCommand = async (command, label) => {
  const reply = await requestHost(
    (requestId) => ({
      type: 'launcher:addCustom',
      requestId,
      commandLine: command,
      ...(label.trim() ? { label } : {}),
    }),
    ['launcher:added'],
    5000,
  );
  return reply?.id
    ? { ok: true, id: reply.id }
    : { ok: false, error: reply?.error ?? 'No reply from host' };
};

export function CustomCommandForm({
  create = addLocalCommand,
  onDone,
}: {
  create?: CreateCommand;
  onDone: (id?: string) => void;
}) {
  const [command, setCommand] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  // An inner layer for Escape, so it cancels the form instead of closing the whole dialog.
  useOverlayEntry('popover', () => onDone());
  useEffect(() => {
    mounted.current = true;
    inputRef.current?.focus();
    return () => {
      mounted.current = false;
    };
  }, []);

  const add = async () => {
    setBusy(true);
    setError(null);
    const result = await create(command, label);
    if (!mounted.current) return;
    setBusy(false);
    if (result.ok) onDone(result.id);
    else setError(result.error);
  };

  return (
    <form
      className="ns-custom"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void add();
      }}
    >
      <input
        ref={inputRef}
        className="ns-input ns-custom__command"
        aria-label="Command"
        placeholder="e.g. aider --model sonnet"
        spellCheck={false}
        value={command}
        onChange={(e) => setCommand(e.target.value)}
      />
      <input
        className="ns-input ns-custom__label"
        aria-label="Label"
        placeholder="Label (optional)"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      {error && (
        <div className="ns-custom__error" role="alert">
          {error}
        </div>
      )}
      <div className="ns-custom__actions">
        <button type="button" className="btn" onClick={() => onDone()}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy}>
          Add
        </button>
      </div>
    </form>
  );
}
