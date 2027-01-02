import { BUILT_IN_PROFILES } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  Assignment,
  Exception,
  PolicyBatchReview,
  ProfileId,
} from '@conduit/workspace/conduit-mcp/policy-types';
import { TOOL_NAMES } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { NativeSelection } from '@conduit/workspace/contracts/native-launch';
import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { IconClose } from '../icons';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { ruleWords } from './permission-words';
import { describeExceptionScope } from './session-permission-exceptions';
import { describeIntent } from './session-permissions-native';

export function PermissionDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(dialog);
  useLayoutEffect(() => {
    const frame = dialog.current;
    return () => {
      if (frame?.contains(document.activeElement)) {
        queueMicrotask(() => {
          if (document.activeElement === document.body) restoreFocus();
        });
      }
    };
  }, [restoreFocus]);

  const dismiss = () => {
    restoreFocus();
    onClose();
  };
  return (
    <ModalLayer
      surface={null}
      backdropClass="modal__backdrop permission-dialog-layer"
      onDismiss={dismiss}
    >
      <div
        className="confirm permission-dialog"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        ref={dialog}
      >
        <header className="confirm__head">
          <h2 className="confirm__title" id={titleId}>
            {title}
          </h2>
          <button className="iconbtn" type="button" aria-label="Close" onClick={dismiss}>
            <IconClose size={15} />
          </button>
        </header>
        {children}
      </div>
    </ModalLayer>
  );
}

interface ReviewItem {
  id: string;
  title: string;
  before: string;
  after: string;
  changed: boolean;
  startsFrom?: ProfileId;
}

export function assignmentReviewItems({
  id,
  title,
  changed,
  before,
  after,
  beforeName,
  afterName,
  spaceName,
  inheritedBefore,
  inheritedAfter = inheritedBefore,
}: {
  id: string;
  title: string;
  changed: boolean;
  before: Assignment | null;
  after: Assignment | null;
  beforeName(id: ProfileId): string;
  afterName(id: ProfileId): string;
  spaceName?(id: string): string;
  inheritedBefore: boolean;
  inheritedAfter?: boolean;
}): ReviewItem[] {
  const items: ReviewItem[] = [];
  const append = (field: string, oldValue: string, newValue: string) => {
    items.push({
      id: `${id}:${items.length}`,
      title: `${title} · ${field}`,
      before: oldValue,
      after: newValue,
      changed,
    });
  };
  const toggle = (enabled: boolean | undefined) => (enabled ? 'On' : 'Off');
  if (before?.profileId !== after?.profileId)
    append(
      'role',
      before ? beforeName(before.profileId) : '—',
      after ? afterName(after.profileId) : '—',
    );
  else if (inheritedBefore !== inheritedAfter)
    append(
      'role',
      inheritedBefore ? 'Follows default' : before ? beforeName(before.profileId) : '—',
      inheritedAfter ? 'Follows default' : after ? afterName(after.profileId) : '—',
    );
  if (Boolean(before?.onScreenOnly) !== Boolean(after?.onScreenOnly))
    append('On-screen only', toggle(before?.onScreenOnly), toggle(after?.onScreenOnly));
  if (Boolean(before?.applyNative) !== Boolean(after?.applyNative))
    append(
      'Use the role’s mode at launch',
      toggle(before?.applyNative),
      toggle(after?.applyNative),
    );

  const key = ({ tool, scope }: Exception) =>
    JSON.stringify([
      tool,
      scope.kind,
      Object.entries(scope).find(([field]) => field !== 'kind')?.[1],
    ]);
  const remaining = [...(after?.exceptions ?? [])];
  const changedBefore = (before?.exceptions ?? []).filter((old) => {
    const match = remaining.findIndex(
      (next) => key(next) === key(old) && ruleWords(next.rule) === ruleWords(old.rule),
    );
    if (match === -1) return true;
    remaining.splice(match, 1);
    return false;
  });
  const exceptionTitle = ({ tool, scope }: Exception) =>
    `${tool} · ${describeExceptionScope(scope, spaceName)}`;
  for (const old of changedBefore) {
    const match = remaining.findIndex((next) => key(next) === key(old));
    const next = match === -1 ? undefined : remaining.splice(match, 1)[0];
    append(exceptionTitle(old), ruleWords(old.rule), next ? ruleWords(next.rule) : '—');
  }
  for (const next of remaining) append(exceptionTitle(next), '—', ruleWords(next.rule));
  return items;
}

const launchMode = (selection: NativeSelection): string =>
  selection.status === 'available' ? describeIntent(selection.intent) : 'Unavailable';

export function ReviewChanges({
  review,
  items,
  sessionName,
  pending,
  message,
  onBack,
  onApply,
  relaunch,
}: {
  review: Extract<PolicyBatchReview, { ok: true }>;
  items: readonly ReviewItem[];
  sessionName(id: string): string;
  pending: boolean;
  message?: string | null;
  onBack(): void;
  onApply(relaunch: boolean): void;
  relaunch: boolean;
}) {
  const source = (id: string) => {
    const saved = review.before.profiles.find((profile) => profile.id === id);
    const startsFrom = items.find((item) => item.id === id)?.startsFrom;
    return (
      saved ??
      review.after.profiles.find((profile) => profile.id === startsFrom) ??
      review.before.profiles.find((profile) => profile.id === startsFrom) ??
      BUILT_IN_PROFILES.find((profile) => profile.id === startsFrom)
    );
  };
  return (
    <PermissionDialog title="Review" onClose={onBack}>
      <div className="permission-review__changes">
        {items.map(({ id, title, before, after, changed }) => (
          <div className="permission-review__change" key={id}>
            <strong>
              {title}
              {changed && ' · Changed elsewhere'}
            </strong>
            <span>
              <span>{before}</span>
              <span> → </span>
              <span className="permission-review__new">{after}</span>
            </span>
          </div>
        ))}
        {review.after.profiles.flatMap((profile) => {
          const prior = source(profile.id);
          return (['claude', 'codex'] as const).flatMap((family) => {
            const before = prior?.nativeModes?.[family] ?? 'unset';
            const after = profile.nativeModes?.[family] ?? 'unset';
            return before === after
              ? []
              : [
                  <div className="permission-review__change" key={`${profile.id}:${family}`}>
                    <strong>
                      {profile.name} · {family === 'claude' ? 'Claude' : 'Codex'}
                    </strong>
                    <span>
                      {before === 'unset' ? 'CLI default' : before} →{' '}
                      <span className="permission-review__new">
                        {after === 'unset' ? 'CLI default' : after}
                      </span>
                    </span>
                  </div>,
                ];
          });
        })}
        {review.after.profiles.flatMap((profile) => {
          const old = source(profile.id);
          return TOOL_NAMES.flatMap((tool) => {
            const before = old ? ruleWords(old.rules[tool]) : null;
            const after = ruleWords(profile.rules[tool]);
            return before === after
              ? []
              : [
                  <div className="permission-review__change" key={`${profile.id}:${tool}`}>
                    <strong>
                      {profile.name} · {tool}
                    </strong>
                    <span>
                      {before !== null && <>{before} → </>}
                      <span className="permission-review__new">{after}</span>
                    </span>
                  </div>,
                ];
          });
        })}
        <div className="permission-review__change">
          <strong>Requests in the last 7 days</strong>
          <span>
            {review.comparison.ok
              ? `${review.comparison.changed} of ${review.comparison.sampled} decided differently`
              : 'Not compared with past requests'}
          </span>
        </div>
        {review.accessLosses.map((id) => (
          <div className="permission-review__change" key={`lost:${id}`}>
            <strong>{sessionName(id)}</strong>
            <span>Loses access</span>
          </div>
        ))}
        {review.nativeChanges.map(({ sessionId, before, after }) => (
          <div className="permission-review__change" key={`native:${sessionId}`}>
            <strong>{sessionName(sessionId)}</strong>
            <span>
              {launchMode(before)} →{' '}
              <span className="permission-review__new">{launchMode(after)}</span>
            </span>
          </div>
        ))}
        {review.consequences.includes('native_launch') && review.nativeChanges.length === 0 && (
          <p>Changes how agents start on their next launch.</p>
        )}
        {message && <p role="alert">{message}</p>}
      </div>
      <div className="confirm__actions">
        <button
          type="button"
          className="btn"
          disabled={pending}
          data-modal-default
          onClick={onBack}
        >
          Back
        </button>
        <button
          type="button"
          className={relaunch ? 'btn' : 'btn btn--primary'}
          disabled={pending}
          onClick={() => onApply(false)}
        >
          {relaunch ? 'Apply, relaunch later' : 'Apply'}
        </button>
        {relaunch && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={pending}
            onClick={() => onApply(true)}
          >
            Apply and relaunch
          </button>
        )}
      </div>
    </PermissionDialog>
  );
}
