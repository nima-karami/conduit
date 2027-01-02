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
  type ReactNode,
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
import { IconCheck, IconClose, IconMore, SessionGlyph } from '../icons';
import { IconWorking } from '../loading/loading';
import { pushToast } from '../overlays/toast-store';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { PermissionsDrawer } from '../permissions/permissions-drawer';
import { InSettingsHead } from '../settings/head-slot';
import { ItemRow } from '../settings/rows';
import type { SettingsTarget } from '../settings/settings-target';
import { useMarked } from '../shell/use-marked';
import { AGENT_SETUP_STR as S } from './agent-setup-strings';
import type { useAgentSetup } from './use-agent-setup';
import '../components/loading-places.css';
import './agent-setup-group.css';

const items = [...ACTIVE_SETUP_ITEMS].reverse();
const programOrder: readonly AgentCli[] = ['claude', 'codex', 'opencode', 'cursor'];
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
  inline = false,
}: {
  file: string;
  home: SetupHome;
  label?(file: string): string;
  inline?: boolean;
}) {
  return (
    <span dir="ltr" className="agent-setup-path" data-inline={inline || undefined}>
      <span aria-hidden="true">{label(shortenedPath(file, home))}</span>
      <span className="sr-only">{label(file)}</span>
    </span>
  );
}

function ReviewFiles({ plan, action }: { plan: SetupPlan; action: SetupRequest['action'] }) {
  const priorState = {
    setup: 'Out of date',
    remove: 'Installed',
    adopt: 'Another Conduit',
    replace: 'Another server',
  }[action];
  return (
    <div className="agent-setup-review__files">
      {AGENT_CLIS.map((cli) => {
        const entries = plan.entries.filter(
          (entry) => entry.cli === cli && !(entry.action === 'skip' && entry.reason === 'current'),
        );
        if (!entries.length) return null;
        const unsupported = items.filter((item) =>
          entries.some((entry) => entry.item === item && entry.reason === 'unsupported'),
        );
        const hook = entries.find((entry) => entry.item === 'hook');
        return (
          <section key={cli}>
            <h4 className="sr-only">{CLI_DISPLAY_NAME[cli]}</h4>
            <ul className="agent-setup-review__list">
              {items.map((item) => {
                const entry = entries.find((entry) => entry.item === item);
                if (!entry || entry.reason === 'unsupported') return null;
                const before =
                  entry.action === 'add'
                    ? 'None'
                    : entry.reason
                      ? S.state[entry.reason]
                      : priorState;
                return (
                  <li key={item}>
                    <div>
                      <strong>
                        {CLI_DISPLAY_NAME[cli]} · {S.labels[item]}
                        {entry.path && item === 'mcp' && (
                          <>
                            {' '}
                            in <SetupPath file={entry.path} home={plan.home} inline />
                          </>
                        )}
                      </strong>
                      {entry.path && item !== 'mcp' && (
                        <SetupPath file={entry.path} home={plan.home} />
                      )}
                      {entry.owner && (
                        <SetupPath file={entry.owner} home={plan.home} label={S.owner} />
                      )}
                      {entry.backupPath && (
                        <SetupPath file={entry.backupPath} home={plan.home} label={S.backup} />
                      )}
                    </div>
                    <span className="agent-setup-review__change">
                      {before}
                      <span aria-hidden="true">→</span>
                      <span className="sr-only">changes to</span>
                      {entry.action === 'remove' ? (
                        'None'
                      ) : entry.action === 'skip' ? (
                        'Unchanged'
                      ) : (
                        <strong>This Conduit</strong>
                      )}
                    </span>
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
    <ModalLayer
      pops
      data-placement="settings"
      onDismiss={phase === 'running' ? undefined : dismiss}
    >
      <div
        ref={panel}
        className="confirm agent-setup-review"
        role={destructive ? 'alertdialog' : 'dialog'}
        aria-modal
        aria-labelledby={title}
      >
        <div className="confirm__head">
          <span id={title} className="confirm__title">
            {label}
          </span>
          {phase !== 'running' && (
            <button type="button" className="iconbtn" aria-label="Dismiss review" onClick={dismiss}>
              <IconClose size={15} />
            </button>
          )}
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
          {plan && phase !== 'done' && <ReviewFiles plan={plan} action={request.action} />}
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
              {request.action === 'setup' ? 'Apply' : label}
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

export function hasSetupAttention(status: SetupStatus | null | undefined): boolean {
  return status?.attention.some(({ item }) => item !== 'skill') ?? false;
}

function setupAction(row: Cli) {
  if (!row.found || !items.some((item) => fixable(row.items[item].state))) return null;
  return items.some((item) => ['outdated', 'edited'].includes(row.items[item].state))
    ? S.update
    : S.setup;
}

function copySettingsPath(file: string) {
  void navigator.clipboard.writeText(clipboardPathText(file)).catch(() => {
    pushToast({ message: 'Couldn’t copy the settings path.', variant: 'error' });
  });
}

function SetupDetails({
  row,
  home,
  connected,
  start,
  refresh,
  dismiss,
  opener,
}: {
  row: Cli;
  home: SetupHome;
  connected: boolean;
  start(request: SetupRequest): void;
  refresh(): void;
  dismiss(): void;
  opener: HTMLElement | undefined;
}) {
  const name = CLI_DISPLAY_NAME[row.cli];
  const main = setupAction(row);
  const file = row.items.mcp.path || row.items.hook.path;
  const remove = items.some((item) => removable(row.items[item].state));
  const review = (action: SetupRequest['action']) => start({ cli: row.cli, action });
  return (
    <PermissionsDrawer
      title={name}
      closeLabel={`Close ${name} details`}
      closeGlyph={<IconClose size={18} />}
      onClose={dismiss}
      opener={opener}
      scrollKey={row.cli}
      footer={
        <div className="agent-setup-actions">
          <button type="button" className="btn btn--sm" disabled={!connected} onClick={refresh}>
            {S.check}
          </button>
          {remove && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={!connected}
              onClick={() => review('remove')}
            >
              {S.removeMenu}
            </button>
          )}
          {main && (
            <button
              type="button"
              className="btn btn--sm btn--primary"
              disabled={!connected}
              onClick={() => review('setup')}
            >
              {main}
            </button>
          )}
        </div>
      }
    >
      <div>
        {row.found &&
          items.map((item) => {
            const { state, owner, path } = row.items[item];
            if (state === 'missing' || state === 'unsupported') return null;
            if (state === 'current') {
              return (
                <ItemRow
                  key={item}
                  name={S.labels[item]}
                  control={
                    <span role="img" aria-label={S.state.current}>
                      <IconCheck size={14} />
                    </span>
                  }
                />
              );
            }
            const action =
              state === 'foreign' ? 'replace' : state === 'other-conduit' ? 'adopt' : null;
            const label = action === 'replace' ? S.replaceMenu : S.adopt;
            return (
              <ItemRow
                key={item}
                name={S.labels[item]}
                attention={S.attention}
                control={
                  <div className="agent-setup-details__value">
                    <span>
                      {state === 'other-conduit' ? 'From another Conduit' : S.state[state]}
                      {owner && <span className="sr-only"> · {S.owner(owner)}</span>}
                      {path && <span className="sr-only"> · {path}</span>}
                    </span>
                    {action && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        disabled={!connected}
                        aria-label={S.itemAction(label, name, S.labels[item])}
                        onClick={() => start({ action, cli: row.cli, item })}
                      >
                        {label}
                      </button>
                    )}
                  </div>
                }
              />
            );
          })}
        {file && (
          <ItemRow
            name="Settings file"
            description={<SetupPath file={file} home={home} />}
            control={
              <button type="button" className="btn btn--sm" onClick={() => copySettingsPath(file)}>
                {S.copyPath}
              </button>
            }
          />
        )}
      </div>
    </PermissionsDrawer>
  );
}

export function AgentSetupGroup({
  setup,
  config,
  connected,
  focusCli,
  spendFocus,
  secondary,
  registerBack,
}: {
  setup: ReturnType<typeof useAgentSetup>;
  config?: SettingsTarget['config'];
  connected: boolean;
  focusCli?: AgentCli;
  spendFocus(): void;
  secondary?: ReactNode;
  registerBack?(handler: (() => boolean) | null): void;
}) {
  const { status, checking, failed, refresh } = setup;
  const [showAll, setShowAll] = useState(false);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const sequence = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const group = useRef<HTMLElement>(null);
  const detailsOpener = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<AgentCli>();
  const details = status?.clis.find((row) => row.cli === selected);
  const layout = useRef<HTMLDivElement>(null);
  useMarked(layout, '.settings-page', 'data-agent-setup-details', details !== undefined);

  const openDetails = (cli: AgentCli) => {
    detailsOpener.current =
      group.current?.querySelector<HTMLButtonElement>(`[data-cli="${cli}"] .item-row__what`) ??
      null;
    setSelected(cli);
  };
  const dismissDetails = useCallback(() => {
    setSelected(undefined);
    requestAnimationFrame(() => detailsOpener.current?.focus());
  }, []);
  useEffect(() => {
    if (!details || !registerBack) return;
    registerBack(() => {
      dismissDetails();
      return true;
    });
    return () => registerBack(null);
  }, [details, dismissDetails, registerBack]);
  useLayoutEffect(() => {
    if (!focusCli || !status?.clis.some((row) => row.cli === focusCli)) return;
    detailsOpener.current =
      group.current?.querySelector<HTMLButtonElement>(`[data-cli="${focusCli}"] .item-row__what`) ??
      null;
    setSelected(focusCli);
    if (!status.clis.find((row) => row.cli === focusCli)?.found) setShowAll(true);
    spendFocus();
  }, [focusCli, spendFocus, status]);

  function showMenu(
    trigger: HTMLElement,
    items: MenuItem[],
    keyboard: boolean,
    point?: { x: number; y: number },
  ) {
    const place = point ?? hangOn(trigger);
    if (!point && isSecondPress(menu, hangOn(trigger))) return setMenu(null);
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
      keyboard,
    });
  }

  function openMenu(event: MouseEvent<HTMLElement>, items: MenuItem[]) {
    event.preventDefault();
    event.stopPropagation();
    const point = event.type === 'contextmenu' ? { x: event.clientX, y: event.clientY } : undefined;
    showMenu(event.currentTarget, items, !point && event.detail === 0, point);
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
    if (opener.current?.isConnected && !opener.current.matches(':disabled')) {
      opener.current.focus();
    } else {
      group.current
        ?.querySelector<HTMLButtonElement>(
          `[data-cli="${review?.request.cli}"] .item-row__what, button:not(:disabled)`,
        )
        ?.focus();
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
  const removableProgram = found.some((row) =>
    items.some((item) => removable(row.items[item].state)),
  );
  const visible = status?.clis
    .filter((row) => row.found || showAll || row.cli === focusCli)
    .sort((a, b) => programOrder.indexOf(a.cli) - programOrder.indexOf(b.cli));
  const menuFor = (row: Cli): MenuItem[] => [
    {
      label: S.removeMenu,
      danger: true,
      disabled: !connected || !items.some((item) => removable(row.items[item].state)),
      onClick: () => start({ action: 'remove', cli: row.cli }),
    },
    { label: S.check, disabled: !connected, onClick: refresh },
    {
      label: S.copyPath,
      disabled: !row.items.mcp.path,
      onClick: () => copySettingsPath(row.items.mcp.path),
    },
  ];
  return (
    <div
      ref={layout}
      className="agent-setup-layout"
      data-details={details !== undefined || undefined}
    >
      <InSettingsHead>
        <button
          type="button"
          className="iconbtn"
          aria-haspopup="menu"
          aria-label={S.menu}
          disabled={!connected}
          onClick={(event) =>
            openMenu(event, [
              {
                label: S.removeAll,
                danger: true,
                disabled: !connected || !removableProgram,
                onClick: () => start({ action: 'remove' }),
              },
              {
                label: showAll ? 'Hide programs that were not found' : 'Show all programs',
                onClick: () => setShowAll(!showAll),
              },
              { label: S.check, disabled: !connected, onClick: refresh },
            ])
          }
        >
          <IconMore size={18} />
        </button>
      </InSettingsHead>
      <section
        className="setgroup agent-setup-programs"
        aria-label={S.title}
        ref={group}
        aria-busy={checking}
        data-setting={S.title}
        tabIndex={-1}
      >
        <div className="setgroup__title agent-setup-row">
          <h3 className="agent-setup-title">{S.title}</h3>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={!connected || !found.some(setupAction)}
            onClick={() => start({ action: 'setup' })}
          >
            {S.setupAll}
          </button>
        </div>
        <div className="setgroup__body">
          {(!connected || failed || !status || found.length === 0) && (
            <p className="settools__hint" role="status">
              {!connected ? S.disconnected : failed ? S.failed : !status ? S.checking : S.empty}
            </p>
          )}
          {visible?.map((row) => {
            const name = CLI_DISPLAY_NAME[row.cli];
            const main = setupAction(row);
            const attention =
              row.found &&
              items.some((item) => {
                const state = row.items[item].state;
                return state !== 'current' && state !== 'missing' && state !== 'unsupported';
              });
            return (
              <div
                key={row.cli}
                data-cli={row.cli}
                role="group"
                aria-label={name}
                onContextMenu={(event) => openMenu(event, menuFor(row))}
                onKeyDown={(event) => {
                  if (event.key !== 'F10' || !event.shiftKey) return;
                  event.preventDefault();
                  event.stopPropagation();
                  showMenu(
                    event.currentTarget.querySelector<HTMLElement>('.item-row__what') ??
                      event.currentTarget,
                    menuFor(row),
                    true,
                  );
                }}
              >
                <ItemRow
                  icon={<SessionGlyph icon={row.cli} size={16} />}
                  name={name}
                  detail={!row.found ? S.state['not-found'] : checking ? S.checking : undefined}
                  attention={attention ? S.attention : undefined}
                  dimmed={!row.found}
                  open={selected === row.cli}
                  onOpen={
                    row.found || row.cli === focusCli ? () => openDetails(row.cli) : undefined
                  }
                  control={
                    main ? (
                      <button
                        type="button"
                        className="btn btn--sm"
                        aria-label={S.actionFor(main, name)}
                        disabled={!connected}
                        onClick={() => start({ action: 'setup', cli: row.cli })}
                      >
                        {main}
                      </button>
                    ) : row.found ? (
                      <button
                        type="button"
                        className="iconbtn"
                        aria-label={S.rowMenu(name)}
                        aria-haspopup="menu"
                        onClick={(event) => openMenu(event, menuFor(row))}
                      >
                        <IconMore size={18} />
                      </button>
                    ) : undefined
                  }
                />
              </div>
            );
          })}
        </div>
      </section>
      {secondary && <div className="agent-setup-secondary">{secondary}</div>}
      {details && status && (
        <div className="agent-setup-details">
          <SetupDetails
            key={details.cli}
            row={details}
            home={status.home}
            connected={connected}
            start={start}
            refresh={refresh}
            dismiss={dismissDetails}
            opener={detailsOpener.current ?? undefined}
          />
        </div>
      )}
      {connected && menu && (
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
    </div>
  );
}

export function RemoteAgentSetup({
  machineId,
  config,
  connected,
  focusCli,
  spendFocus,
  secondary,
  registerBack,
}: {
  machineId: string;
  config: SettingsTarget['config'];
  connected: boolean;
  focusCli?: AgentCli;
  spendFocus(): void;
  secondary?: ReactNode;
  registerBack?(handler: (() => boolean) | null): void;
}) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const refresh = useCallback(() => {
    if (!connected) return;
    const id = ++request.current;
    setChecking(true);
    void config({ op: 'setup.get' }, () => id === request.current).then((reply) => {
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
      secondary={secondary}
      registerBack={registerBack}
    />
  );
}
