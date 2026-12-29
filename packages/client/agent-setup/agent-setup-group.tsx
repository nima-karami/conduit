import {
  AGENT_CLIS,
  type AgentCli,
  CLI_DISPLAY_NAME,
} from '@conduit/workspace/conduit-mcp/install-types';
import type {
  SetupHome,
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupState,
  SetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import { ACTIVE_SETUP_ITEMS } from '@conduit/workspace/conduit-mcp/setup-types';
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { agentSetupApply, agentSetupPlan, subscribe } from '../bridge';
import { ContextMenu, type MenuItem, type MenuState } from '../components/context-menu';
import { hangOn, isSecondPress } from '../components/menu-button';
import { ModalLayer } from '../components/modal-layer';
import { clipboardPathText } from '../files/clipboard-paths';
import { IconChevron } from '../icons';
import { IconWorking } from '../loading/loading';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useUnfolding } from '../motion/unfolding';
import { useFocusTrap } from '../overlays/use-focus-trap';
import type { SettingsTarget } from '../settings/settings-target';
import { AGENT_SETUP_STR as S } from './agent-setup-strings';
import type { useAgentSetup } from './use-agent-setup';
import '../components/loading-places.css';

const items = [...ACTIVE_SETUP_ITEMS].reverse();
const states: SetupState[] = [
  'unreadable',
  'foreign',
  'other-conduit',
  'edited',
  'outdated',
  'missing',
  'current',
];
const marks: Record<SetupState | 'not-found', string> = {
  current: '✓',
  outdated: '↑',
  edited: '↑',
  missing: '−',
  'other-conduit': '⧉',
  foreign: '⛔',
  unreadable: '⚠',
  unsupported: '⊘',
  'not-found': '⊘',
};
const fixable = (state: SetupState) =>
  state === 'missing' || state === 'outdated' || state === 'edited';
const removable = (state: SetupState) =>
  state === 'current' || state === 'outdated' || state === 'edited' || state === 'other-conduit';
type Cli = SetupStatus['clis'][number];

function shortenedPath(file: string, home: SetupHome): string {
  const windows = home.prefix === '%USERPROFILE%';
  const comparable = (value: string) =>
    windows ? value.replaceAll('\\', '/').toLowerCase() : value;
  const root = comparable(home.path).replace(/\/+$/, '');
  const candidate = comparable(file);
  if (candidate === root) return home.prefix;
  if (!candidate.startsWith(`${root}/`)) return file;
  const suffix = file.slice(root.length + 1);
  return windows ? `${home.prefix}\\${suffix.replaceAll('/', '\\')}` : `~/${suffix}`;
}

function SetupPath({
  file,
  home,
  label = (path) => path,
}: {
  file: string;
  home: SetupHome;
  label?(file: string): string;
}) {
  return (
    <div dir="ltr" className="agent-setup-path">
      <span aria-hidden="true">{label(shortenedPath(file, home))}</span>
      <span className="sr-only">{label(file)}</span>
    </div>
  );
}

function ReviewFiles({ plan }: { plan: SetupPlan }) {
  return (
    <div className="agent-setup-review__files">
      {AGENT_CLIS.map((cli) => {
        const entries = plan.entries.filter((entry) => entry.cli === cli);
        if (!entries.length) return null;
        const unsupported = items.filter((item) =>
          entries.some((entry) => entry.item === item && entry.reason === 'unsupported'),
        );
        const hook = entries.find((entry) => entry.item === 'hook');
        return (
          <section key={cli}>
            <h4>{CLI_DISPLAY_NAME[cli]}</h4>
            <ul className="agent-setup-review__list">
              {items.map((item) => {
                const entry = entries.find((entry) => entry.item === item);
                if (!entry || entry.reason === 'unsupported') return null;
                return (
                  <li key={item}>
                    <strong>{S.labels[item]}</strong> · {S.action[entry.action]}
                    {entry.reason && ` (${S.state[entry.reason]})`}
                    {entry.path && <SetupPath file={entry.path} home={plan.home} />}
                    {entry.owner && (
                      <SetupPath file={entry.owner} home={plan.home} label={S.owner} />
                    )}
                    {entry.backupPath && (
                      <SetupPath file={entry.backupPath} home={plan.home} label={S.backup} />
                    )}
                  </li>
                );
              })}
              {unsupported.length > 0 && (
                <li>{S.unsupportedItems(unsupported.map((item) => S.labels[item]).join(', '))}</li>
              )}
              {plan.permissions
                .filter((rule) => rule.cli === cli)
                .map((rule) => (
                  <li key={rule.path}>
                    <strong>{S.permission}</strong>
                    <SetupPath file={rule.path} home={plan.home} />
                    {rule.backupPath &&
                      !entries.some(
                        (entry) => entry.path === rule.path && entry.backupPath === rule.backupPath,
                      ) && <SetupPath file={rule.backupPath} home={plan.home} label={S.backup} />}
                  </li>
                ))}
            </ul>
            {cli === 'codex' && hook && (
              <p>{hook.action === 'remove' ? S.codexRemove : S.codexTrust}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Badge({ state }: { state: SetupState | 'not-found' }) {
  return (
    <span className={`mcp-install-row__status agent-setup-status agent-setup-status--${state}`}>
      <span aria-hidden="true">{marks[state]}</span> {S.state[state]}
    </span>
  );
}

type ReviewState =
  | { request: SetupRequest; phase: 'planning' | 'failed' | 'incompatible' }
  | { request: SetupRequest; phase: 'ready' | 'running'; plan: SetupPlan }
  | { request: SetupRequest; phase: 'done'; plan: SetupPlan; result: SetupResult[] };

function Review({
  review,
  applyReview,
  retry,
  close,
}: {
  review: ReviewState;
  applyReview(plan: SetupPlan): void;
  retry(): void;
  close(): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { restoreFocus } = useFocusTrap(panel);
  const title = useId();
  const { phase, request } = review;
  const plan = 'plan' in review ? review.plan : null;
  const destructive = request.action === 'replace' || request.action === 'remove';
  const label = {
    setup: S.setup,
    remove: S.remove,
    replace: S.replace,
    adopt: S.adopt,
  }[request.action];
  const codexHook = plan?.entries.find((entry) => entry.cli === 'codex' && entry.item === 'hook');
  const hasChanges = plan?.entries.some((entry) => entry.action !== 'skip') ?? false;
  const partial = phase === 'done' && review.result.some((r) => !r.ok);
  const changed = phase === 'done' && review.result.some((r) => !r.ok && r.code === 'ECHANGED');

  useLayoutEffect(() => {
    if (phase === 'running') progress.current?.focus();
    else if (phase === 'planning' || (phase === 'ready' && destructive && hasChanges))
      cancel.current?.focus();
    else primary.current?.focus();
  }, [phase, destructive, hasChanges]);

  const dismiss = () => {
    restoreFocus();
    close();
  };

  return (
    <ModalLayer pops onDismiss={phase === 'running' ? undefined : dismiss}>
      <div
        ref={panel}
        className="confirm agent-setup-review"
        role={destructive ? 'alertdialog' : 'dialog'}
        aria-modal
        aria-labelledby={title}
      >
        <div className="confirm__head">
          <span id={title} className="confirm__title">
            {request.action === 'setup' ? S.review : label}
          </span>
        </div>
        <div className="agent-setup-review__body">
          <div
            ref={progress}
            className={phase === 'planning' || phase === 'running' ? 'drop-line' : undefined}
            tabIndex={-1}
            role="status"
            aria-live="polite"
          >
            {(phase === 'planning' || phase === 'running') && <IconWorking size={12} />}
            {phase === 'planning' && S.planning}
            {phase === 'failed' && S.failed}
            {phase === 'incompatible' && S.incompatible}
            {phase === 'running' && S.working}
            {phase === 'ready' && !hasChanges && S.unchanged}
            {phase === 'done' && (
              <>
                <p>
                  {partial
                    ? S.partial(review.result.filter((r) => r.ok).length, review.result.length)
                    : request.action === 'remove'
                      ? S.removeResult(review.result.length)
                      : S.result(review.result.length)}
                </p>
                <ul>
                  {review.result.map((r) => (
                    <li key={r.cli}>
                      {CLI_DISPLAY_NAME[r.cli]} ·{' '}
                      {r.ok
                        ? '✓'
                        : r.code === 'ECHANGED'
                          ? S.changed
                          : S.failedItem(r.path, r.code)}
                      {r.notes.map((note) => (
                        <div key={note}>{note}</div>
                      ))}
                    </li>
                  ))}
                </ul>
                {codexHook && codexHook.action !== 'skip' && (
                  <p>{codexHook.action === 'remove' ? S.codexRemove : S.codexTrust}</p>
                )}
              </>
            )}
          </div>
          {plan && phase !== 'done' && <ReviewFiles plan={plan} />}
        </div>
        <div className="confirm__actions">
          {(phase === 'planning' || phase === 'failed' || (phase === 'ready' && hasChanges)) && (
            <button type="button" ref={cancel} className="btn" onClick={dismiss}>
              {S.cancel}
            </button>
          )}
          {phase === 'ready' && hasChanges && plan && (
            <button
              type="button"
              ref={primary}
              className={`btn ${destructive ? 'btn--danger' : 'btn--primary'}`}
              onClick={() => applyReview(plan)}
            >
              {label}
            </button>
          )}
          {(phase === 'failed' || partial) && (
            <button type="button" ref={primary} className="btn btn--primary" onClick={retry}>
              {changed ? S.reviewAgain : S.retry}
            </button>
          )}
          {(phase === 'done' || phase === 'incompatible' || (phase === 'ready' && !hasChanges)) && (
            <button
              type="button"
              ref={partial ? undefined : primary}
              className="btn"
              onClick={dismiss}
            >
              {S.close}
            </button>
          )}
        </div>
      </div>
    </ModalLayer>
  );
}

const GROUPS = {
  blocks: '.mcp-install-row',
  lines: '.agent-setup-items > li',
  chevron: '.agent-setup-expander svg',
};

function CliRow({
  row,
  home,
  expanded,
  toggle,
  focus,
  spent,
  start,
  refresh,
  openMenu,
}: {
  row: Cli;
  home: SetupHome;
  expanded: boolean;
  toggle(): void;
  focus: boolean;
  spent(): void;
  start(request: SetupRequest): void;
  refresh(): void;
  openMenu(event: MouseEvent<HTMLElement>, entries: MenuItem[]): void;
}) {
  const expander = useRef<HTMLButtonElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const itemList = useId();
  const name = CLI_DISPLAY_NAME[row.cli];
  const itemStates = items.map((item) => row.items[item].state);
  const state = row.found
    ? (states.find((state) => itemStates.includes(state)) ?? 'current')
    : 'not-found';
  const canSetup = row.found && itemStates.some(fixable);
  const main =
    itemStates.includes('outdated') || itemStates.includes('edited') ? S.update : S.setup;
  const contextEntries: MenuItem[] = [
    {
      label: S.removeMenu,
      danger: true,
      disabled: !itemStates.some(removable),
      onClick: () => start({ action: 'remove', cli: row.cli }),
    },
    {
      label: S.copyPath,
      onClick: () => {
        void navigator.clipboard.writeText(clipboardPathText(row.items.mcp.path));
      },
    },
  ];

  useLayoutEffect(() => {
    if (!focus) return;
    expander.current?.scrollIntoView({ block: 'nearest' });
    expander.current?.focus();
    spent();
  }, [focus, spent]);

  return (
    <div
      className="mcp-install-row"
      role="group"
      aria-label={name}
      data-cli={row.cli}
      onContextMenu={(event) => openMenu(event, contextEntries)}
      onKeyDown={(event) => {
        if (event.shiftKey && event.key === 'F10') {
          event.preventDefault();
          menuButton.current?.click();
        }
      }}
    >
      <div className="mcp-install-row__head mcp-install-row__head--control">
        <button
          type="button"
          ref={expander}
          className="btn btn--sm agent-setup-expander"
          aria-expanded={expanded}
          aria-controls={itemList}
          onClick={toggle}
        >
          <IconChevron size={12} />
          <span>{name}</span>
        </button>
        <Badge state={state} />
        <div className="agent-setup-actions">
          {canSetup ? (
            <button
              type="button"
              className="btn btn--sm"
              aria-label={S.actionFor(main, name)}
              onClick={() => start({ action: 'setup', cli: row.cli })}
            >
              {main}
            </button>
          ) : (
            (state === 'unreadable' || state === 'not-found') && (
              <button
                type="button"
                className="btn btn--sm"
                aria-label={S.actionFor(S.check, name)}
                onClick={refresh}
              >
                {S.check}
              </button>
            )
          )}
          <button
            type="button"
            ref={menuButton}
            className="btn btn--sm"
            aria-label={S.rowMenu(name)}
            aria-haspopup="menu"
            onClick={(event) => openMenu(event, contextEntries)}
          >
            ⋯
          </button>
        </div>
      </div>
      <ul id={itemList} className="agent-setup-items" hidden={!expanded}>
        {items.map((item) => {
          const { state, path, owner } = row.items[item];
          const action =
            state === 'foreign' ? 'replace' : state === 'other-conduit' ? 'adopt' : null;
          const label = action === 'replace' ? S.replaceMenu : S.adopt;
          return (
            <li key={item} aria-label={`${S.labels[item]} ${path}`}>
              <strong>{S.labels[item]}</strong> <Badge state={state} />
              {path && <SetupPath file={path} home={home} />}
              {owner && <SetupPath file={owner} home={home} label={S.owner} />}
              {row.cli === 'codex' && item === 'hook' && (
                <p className="mcp-install-row__note">{S.codexTrust}</p>
              )}
              {action && (
                <button
                  type="button"
                  className="btn btn--sm"
                  aria-label={S.itemAction(label, name, S.labels[item])}
                  onClick={() => start({ action, cli: row.cli, item })}
                >
                  {label}
                </button>
              )}
              {state === 'unreadable' && (
                <button
                  type="button"
                  className="btn btn--sm"
                  aria-label={S.itemAction(S.check, name, S.labels[item])}
                  onClick={refresh}
                >
                  {S.check}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AgentSetupGroup({
  setup,
  config,
  connected,
  focusCli,
  spendFocus,
}: {
  setup: ReturnType<typeof useAgentSetup>;
  config?: SettingsTarget['config'];
  connected: boolean;
  focusCli?: AgentCli;
  spendFocus(): void;
}) {
  const { status, checking, failed, refresh } = setup;
  const [showAll, setShowAll] = useState(false);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const sequence = useRef(0);
  const summaryId = useId();
  const opener = useRef<HTMLElement | null>(null);
  const group = useRef<HTMLElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<readonly AgentCli[]>([]);
  useUnfolding(rows, open.join(), GROUPS);

  function openMenu(event: MouseEvent<HTMLElement>, items: MenuItem[]) {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    const place: Pick<MenuState, 'x' | 'y' | 'anchor' | 'trigger'> =
      event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : hangOn(trigger);
    if (isSecondPress(menu, place)) return setMenu(null);
    setMenu({
      ...place,
      items: items.map((item) => ({
        ...item,
        onClick: () => {
          const focus =
            trigger instanceof HTMLButtonElement
              ? trigger
              : trigger.querySelector<HTMLButtonElement>('button');
          focus?.focus();
          item.onClick?.();
        },
      })),
      keyboard: event.detail === 0 && event.type !== 'contextmenu',
    });
  }

  function start(request: SetupRequest) {
    const serial = ++sequence.current;
    if (!review) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement ? active : null;
    }
    setReview({ request, phase: 'planning' });
    const planning = config
      ? config({ op: 'setup.plan', request }).then((reply) => {
          if (!reply.ok || reply.result.op !== 'setupPlan')
            throw new Error('Setup plan unavailable');
          return reply.result.plan;
        })
      : agentSetupPlan(request);
    void planning.then(
      (plan) => {
        if (sequence.current !== serial) return;
        // Applying a plan commits every entry, including changes hidden by a newer UI.
        if (plan.entries.some((entry) => entry.item === 'skill' && entry.action !== 'skip')) {
          setReview({ request, phase: 'incompatible' });
          return;
        }
        setReview({ request, phase: 'ready', plan });
      },
      () => {
        if (sequence.current === serial) setReview({ request, phase: 'failed' });
      },
    );
  }

  function close() {
    ++sequence.current;
    if (review?.phase === 'done' && review.request.action === 'remove' && review.request.cli) {
      group.current
        ?.querySelector<HTMLButtonElement>(`[data-cli="${review.request.cli}"] button`)
        ?.focus();
    } else if (opener.current?.isConnected && !opener.current.matches(':disabled')) {
      opener.current.focus();
    } else {
      group.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }
    setReview(null);
  }

  function applyReview(plan: SetupPlan) {
    if (review?.phase !== 'ready' || !connected) return;
    const { request } = review;
    setReview({ request, phase: 'running', plan });
    if (config) {
      void config({ op: 'setup.apply', planId: plan.id }).then((reply) => {
        refresh();
        if (reply.ok && reply.result.op === 'setupApplied') {
          setReview({ request, phase: 'done', plan, result: reply.result.results });
        } else if (
          !reply.ok &&
          (reply.error === 'not_found' || reply.error === 'refused' || reply.error === 'stale')
        ) {
          start(request);
        } else {
          setReview({ request, phase: 'failed' });
        }
      });
      return;
    }
    void agentSetupApply(plan.id).then(
      (result) => setReview({ request, phase: 'done', plan, result }),
      () => {
        refresh();
        setReview({ request, phase: 'failed' });
      },
    );
  }

  const found = status?.clis.filter((row) => row.found) ?? [];
  const needs = found.filter((row) =>
    items.some((item) => !['current', 'unsupported'].includes(row.items[item].state)),
  ).length;
  const canSetup = found.some((row) => items.some((item) => fixable(row.items[item].state)));
  const attention = status?.attention.find(({ item }) => item !== 'skill');
  const summary =
    !connected || failed
      ? S.disconnected
      : !status
        ? S.checking
        : found.length === 0
          ? S.empty
          : needs === 0
            ? S.done
            : found.every((row) => items.every((item) => !removable(row.items[item].state)))
              ? S.first
              : S.count(needs, found.length);

  return (
    <section
      className="setgroup"
      aria-label={S.title}
      ref={group}
      aria-busy={checking}
      data-setting={S.title}
      tabIndex={-1}
    >
      <div className="setgroup__title agent-setup-row">
        <h3 className="agent-setup-title">{S.title}</h3>
        <div className="agent-setup-actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={!connected || !canSetup}
            aria-describedby={`${summaryId} ${summaryId}-gate`}
            title={MCP_STR.install.singleGate}
            onClick={() => start({ action: 'setup' })}
          >
            {S.setupAll}
          </button>
          <button
            type="button"
            className="btn btn--sm"
            aria-haspopup="menu"
            aria-label={S.menu}
            onClick={(event) =>
              openMenu(event, [
                {
                  label: S.removeAll,
                  danger: true,
                  disabled: !found.some((row) =>
                    items.some((item) => removable(row.items[item].state)),
                  ),
                  onClick: () => start({ action: 'remove' }),
                },
                { label: showAll ? S.hide : S.show, onClick: () => setShowAll(!showAll) },
                { label: S.check, onClick: refresh },
              ])
            }
          >
            ⋯
          </button>
        </div>
      </div>
      <div className="setgroup__body" ref={rows}>
        <p id={`${summaryId}-gate`} className="sr-only">
          {MCP_STR.install.singleGate}
        </p>
        <p
          id={summaryId}
          className={checking ? 'settools__hint drop-line' : 'settools__hint'}
          aria-live="polite"
        >
          {checking && <IconWorking size={12} />}
          {summary}
          {attention && ` ${CLI_DISPLAY_NAME[attention.cli]} · ${S.state[attention.state]}.`}
        </p>
        {status?.clis
          .filter((row) => row.found || showAll || row.cli === focusCli)
          .map((row) => (
            <CliRow
              key={row.cli}
              row={row}
              home={status.home}
              expanded={open.includes(row.cli)}
              toggle={() =>
                setOpen((now) =>
                  now.includes(row.cli) ? now.filter((cli) => cli !== row.cli) : [...now, row.cli],
                )
              }
              focus={row.cli === focusCli}
              spent={() => {
                if (!row.found) setShowAll(true);
                spendFocus();
              }}
              start={start}
              refresh={refresh}
              openMenu={openMenu}
            />
          ))}
      </div>
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => {
            setMenu(null);
          }}
        />
      )}
      {review && (
        <Review
          review={review}
          close={close}
          applyReview={applyReview}
          retry={() => start(review.request)}
        />
      )}
    </section>
  );
}

export function RemoteAgentSetup({
  machineId,
  config,
  connected,
  focusCli,
  spendFocus,
}: {
  machineId: string;
  config: SettingsTarget['config'];
  connected: boolean;
  focusCli?: AgentCli;
  spendFocus(): void;
}) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const refresh = useCallback(() => {
    if (!connected) return;
    const id = ++request.current;
    setChecking(true);
    void config({ op: 'setup.get' }).then((reply) => {
      if (id !== request.current) return;
      const result = reply.ok && reply.result.op === 'setup' ? reply.result.status : null;
      setStatus(result);
      setFailed(result === null);
      setChecking(false);
    });
  }, [config, connected]);
  useEffect(() => {
    refresh();
    const unsubscribe = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs.setup) refresh();
    });
    return () => {
      request.current += 1;
      unsubscribe();
    };
  }, [machineId, refresh]);
  return (
    <AgentSetupGroup
      setup={{ status, checking: checking && connected, failed, refresh }}
      connected={connected}
      config={config}
      focusCli={focusCli}
      spendFocus={spendFocus}
    />
  );
}
