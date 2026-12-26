import type { LibraryChange } from '@conduit/protocol/network/library';
import { computeFileReview } from '@conduit/workspace/review-hunks';
import { ArrowLeft, KeyRound as IconKeyRound } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { contentOf } from './approval';
import type { Open } from './changes';
import { Author, authorName, Dialog, Icon, State, useLibrary, useLoad } from './common';
import { type FilePair, pending, titleOf } from './data';
import { unanswered } from './refusal';
import { lineOf, shown, shownFile } from './shown';

type Lines = ReturnType<typeof computeFileReview>['hunks'][number]['lines'];
/** Line endings stay only on changed lines that stand beside other endings. */
function withEndings(lines: Lines, before: string, after: string) {
  const endingsOf = (text: string) =>
    text
      .split('\n')
      .map((line) => lineOf(line).ending)
      .filter(Boolean);
  const texts = new Map<number, string>();
  for (let i = 0; i < lines.length; ) {
    let end = i;
    while (end < lines.length && lines[end].kind !== 'context') end++;
    const block = lines.slice(i, end);
    const own = block.map(({ text }) => lineOf(text).ending).filter(Boolean);
    const other = !block.some(({ kind }) => kind === 'del')
      ? endingsOf(before)
      : !block.some(({ kind }) => kind === 'add')
        ? endingsOf(after)
        : [];
    const differ = new Set([...own, ...other]).size > 1;
    for (const { seq, text } of block) texts.set(seq, differ ? text : lineOf(text).text);
    if (end < lines.length) texts.set(lines[end].seq, lineOf(lines[end].text).text);
    i = end + 1;
  }
  return texts;
}

export function Diff({ pair, side }: { pair: FilePair; side?: 'before' | 'after' }) {
  const { path, before, after, from, binary } = pair;
  const { hunks, texts, count } = useMemo(() => {
    const left = shownFile(before),
      right = shownFile(after);
    const { hunks } = computeFileReview(left.text, right.text, 1);
    return {
      hunks,
      texts: withEndings(
        hunks.flatMap(({ lines }) => lines),
        left.text,
        right.text,
      ),
      count:
        side === 'before' ? left.count : side === 'after' ? right.count : left.count + right.count,
    };
  }, [before, after, side]);
  return (
    <div className="lib-diff">
      {path && (
        <div className="lib-muted">
          {pair.action && `${pair.action} `}
          {from && `${shown(from)} → `}
          {shown(path)}
          {binary ? ' (Base64)' : ''}
        </div>
      )}
      {count > 0 && (
        <div className="lib-muted">
          {count} hidden character{count === 1 ? '' : 's'}
        </div>
      )}
      {hunks.length === 0 && before !== after ? (
        <>
          <div data-kind="del">{shownFile(before).text}</div>
          <div data-kind="add">{shownFile(after).text}</div>
        </>
      ) : (
        hunks.map((h) => (
          <div key={h.lines[0]?.seq} className="lib-hunk">
            {h.lines.map((l) =>
              (side === 'before' && l.kind === 'add') ||
              (side === 'after' && l.kind === 'del') ? null : (
                <div key={l.seq} data-kind={l.kind}>
                  {!side && (l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  ')}
                  {texts.get(l.seq) || ' '}
                </div>
              ),
            )}
          </div>
        ))
      )}
    </div>
  );
}

const states = {
  pending: null,
  out_of_date: 'Out of date',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};
export function Review({
  change: opened,
  open,
  done,
  back,
}: {
  change: LibraryChange;
  open: Open;
  /** The change is settled. */
  done(): void;
  back(): void;
}) {
  const { api, dir, canApprove, canEdit, head, entries, run, busy, refresh, savedAt } =
    useLibrary();
  /** The text on screen. It becomes another one only when the person asks for that. */
  const [{ change, turn }, show] = useState({ change: opened, turn: 0 });
  const [declining, setDeclining] = useState(false),
    [reason, setReason] = useState('');
  const { id } = change;
  const latest = useLoad(id, () => api.change(id));
  const now = latest.data ?? change;
  const updated = pending(now) && contentOf(now) !== contentOf(change);
  const answerable = pending(now) && !updated && !latest.lost && savedAt === undefined;
  const { data, error } = useLoad(`${id} ${turn}`, () => api.diff(change));
  const region = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what had the focus is gone with each other text
  useEffect(() => region.current?.focus(), [turn]);
  const mine =
    change.author.kind === 'person' ? change.author.id === dir.me : change.author.person === dir.me;
  const settle = (state: LibraryChange['state'], job: () => Promise<unknown>) =>
    run(async () => {
      try {
        await job();
      } catch (e) {
        refresh();
        if (!unanswered(e) || (await api.change(id)).state !== state) throw e;
      }
      done();
    });
  const update = () =>
    run(async () => {
      const made = await api.replace(change, head?.n ?? 0, entries);
      open(made);
      try {
        if (mine && pending(made)) await api.withdraw(id);
      } catch (e) {
        if (pending(await api.change(id))) throw e;
      } finally {
        refresh();
      }
    });
  const title = shown(titleOf(change));
  return (
    <div
      className="lib-review lib-change"
      ref={region}
      tabIndex={-1}
      role="region"
      aria-label={title}
    >
      <div className="lib-scroll">
        <div className="lib-line lib-byline">
          <Icon name="Back" onClick={back}>
            <ArrowLeft size={16} />
          </Icon>
          {!latest.lost && (
            <>
              <span className="lib-change-author">
                <Author actor={change.author} />
              </span>
              <strong>{title}</strong>
              <span className="lib-muted lib-change-name">{authorName(dir, change.author)}</span>
              {states[now.state] && (
                <span className="lib-tag" role="status">
                  {states[now.state]}
                </span>
              )}
            </>
          )}
        </div>
        {latest.lost ? (
          <State error={latest.error} />
        ) : (
          <>
            {updated && (
              <div className="lib-line" role="status">
                This change was updated.
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    setDeclining(false);
                    show({ change: now, turn: turn + 1 });
                  }}
                >
                  Show
                </button>
              </div>
            )}
            <p>{shown(change.reason, true)}</p>
            {!data ? (
              <State error={error} />
            ) : (
              data.map((pair) => <Diff key={pair.path} pair={pair} />)
            )}
            {now.declineReason && <p>{shown(now.declineReason, true)}</p>}
          </>
        )}
      </div>
      {answerable && (
        <div className="lib-footer">
          {mine && (
            <button
              className="btn btn--ghost"
              disabled={busy}
              onClick={() => settle('withdrawn', () => api.withdraw(id))}
            >
              Withdraw
            </button>
          )}
          {canApprove && (
            <button className="btn btn--ghost" disabled={busy} onClick={() => setDeclining(true)}>
              Decline<span className="lib-ellipsis">…</span>
            </button>
          )}
          {now.state === 'out_of_date'
            ? canEdit && (
                <button
                  className="btn btn--primary"
                  disabled={busy || !data?.length}
                  onClick={update}
                >
                  Update
                </button>
              )
            : canApprove && (
                <button
                  className="btn btn--primary"
                  disabled={busy || !data?.length}
                  onClick={() => settle('approved', () => api.approveShown(change))}
                >
                  <IconKeyRound size={14} />
                  Approve
                </button>
              )}
        </div>
      )}
      {declining && answerable && (
        <Dialog
          title="Decline change"
          close={() => setDeclining(false)}
          actions={
            <button
              className="btn btn--danger"
              disabled={busy}
              onClick={() => settle('declined', () => api.decline(id, reason))}
            >
              Decline
            </button>
          }
        >
          <textarea
            className="modal__input"
            aria-label="Reason"
            placeholder="Reason (optional)"
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Dialog>
      )}
    </div>
  );
}
