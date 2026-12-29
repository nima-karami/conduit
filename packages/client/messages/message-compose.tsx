import {
  ATTACHMENT_ITEMS,
  ATTACHMENT_MESSAGE_BYTES,
} from '@conduit/protocol/network/message-attachments';
import { MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import {
  type Handle,
  HUMAN_HANDLE,
  type MessageKind,
  type Priority,
} from '@conduit/workspace/conduit-mcp/types';
import { parseAddress } from '@conduit/workspace/network/addresses';
import { Monitor, Paperclip } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { canSave } from '../bridge';
import { Segmented } from '../components/segmented';
import { SelectField } from '../components/select-field';
import { requestHost } from '../host-request';
import { IconWorking } from '../loading/loading';
import { useChips } from '../motion/chips';
import {
  type ComposeAttempt,
  type ComposeDraft,
  clearComposeDraft,
  keepComposeDraft,
  readComposeDraft,
} from './compose-drafts';
import { MCP_STR } from './conduit-mcp-strings';
import { type ComposeTarget, recipientName } from './conduit-mcp-view-model';
import { useDisplayHandle } from './display-handle';
import type { QueuePersonMail } from './person-mail-status';
import { type PersonMessageFile, readMessageFile, sendPersonMessage } from './person-message';
import { REFUSAL_STR } from './refusal-strings';
import type { ConduitMcpApi } from './use-conduit-mcp';

export interface MessageComposeProps {
  api: ConduitMcpApi;
  targets: ComposeTarget[];
  queuePersonMail?: QueuePersonMail;
  initialRecipient?: Handle;
  draftAgent?: Handle | null;
  replyTo: { threadId: string; to: Handle[] } | null;
  onDone(): void;
}

const PRIORITIES: readonly { id: Priority; label: string }[] = (
  ['fyi', 'normal', 'urgent'] as const
).map((id) => ({ id, label: MCP_STR.priority[id] }));
const KINDS = (['inform', 'request', 'question', 'done'] as const).map((value) => ({
  value,
  label: MCP_STR.kind[value],
}));

type Phase = { t: 'idle' } | { t: 'sending' } | { t: 'failed'; lines: string[] };

export function MessageCompose({
  api,
  targets,
  queuePersonMail,
  replyTo,
  initialRecipient,
  draftAgent,
  onDone,
}: MessageComposeProps) {
  const display = useDisplayHandle();
  const replyThreadId = replyTo?.threadId ?? null;
  const draftKey = replyThreadId ?? (draftAgent ? `agent:${draftAgent}` : null);
  const [{ draft, generation }] = useState(() => readComposeDraft(draftKey));
  const [to, setTo] = useState<Handle[]>(() =>
    [
      ...new Set([
        ...(draft?.to ?? replyTo?.to ?? []),
        ...(initialRecipient ? [initialRecipient] : []),
      ]),
    ].filter((h) => h !== HUMAN_HANDLE),
  );
  const [attachments, setAttachments] = useState<PersonMessageFile[]>(draft?.attachments ?? []);
  const [search, setSearch] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLDivElement>(null);
  useChips(files, 'button.iconbtn');
  const attempts = useRef(draft?.attempts ?? new Map<Handle, ComposeAttempt>());
  const personRecipients = useRef(
    draft?.personRecipients ??
      new Set(
        targets
          .filter((target) => target.personTarget && to.includes(target.handle))
          .map(({ handle }) => handle),
      ),
  );
  const sending = useRef(false);
  const [fileError, setFileError] = useState('');
  const [subject, setSubject] = useState(draft?.subject ?? '');
  const [body, setBody] = useState(draft?.body ?? '');
  const [priority, setPriority] = useState<Priority>(draft?.priority ?? 'normal');
  const [kind, setKind] = useState<MessageKind>(draft?.kind ?? 'inform');
  const [phase, setPhase] = useState<Phase>({ t: 'idle' });
  // A partial send keeps the same thread when the remaining recipients are retried.
  const [sentThreadId, setSentThreadId] = useState<string | null>(draft?.sentThreadId ?? null);
  const threadId = replyThreadId ?? sentThreadId;
  const sent = useRef(false);
  const lastSaved = useRef<ComposeDraft | undefined>(undefined);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (sent.current) return;
    const next = {
      to,
      attachments,
      subject,
      body,
      priority,
      kind,
      sentThreadId,
      attempts: attempts.current,
      personRecipients: personRecipients.current,
    };
    lastSaved.current = next;
    keepComposeDraft(draftKey, next, generation);
  }, [draftKey, to, attachments, subject, body, priority, kind, sentThreadId, generation]);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const firstRecipientRef = useRef<HTMLInputElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const ids = { subject: useId(), body: useId() };

  // A reply already knows who it is for; the next thing to say is the message.
  useEffect(() => {
    if (replyTo) bodyRef.current?.focus();
    else (firstRecipientRef.current ?? subjectRef.current)?.focus();
  }, [replyTo]);

  // A reply's recipients may include a session that has since lost its handle: still listed,
  // so the human sees who the thread was with.
  const rows = [
    ...targets,
    ...to
      .filter((h) => !targets.some((t) => t.handle === h))
      .map(
        (handle): ComposeTarget => ({
          handle,
          label: recipientName(handle, display),
          group: 'Thread recipients',
        }),
      ),
  ];
  const term = search.trim().toLowerCase();
  const filtered = rows.filter((row) =>
    [row.label, row.machineName, row.group].some((value) => value?.toLowerCase().includes(term)),
  );
  const signedIn = targets.some((row) => row.personTarget);
  const showFiles = canSave || signedIn || attachments.length > 0;
  const selected = targets.filter((row) => to.includes(row.handle));
  const remote = selected.some(
    (row) => row.personTarget || Boolean(parseAddress(row.handle)?.machine),
  );
  const limit = remote ? ATTACHMENT_MESSAGE_BYTES : 25 * 1024 * 1024;
  const fits = (entries: readonly PersonMessageFile[]) =>
    entries.length <= ATTACHMENT_ITEMS &&
    entries.every(({ file }) => file.size <= ATTACHMENT_MESSAGE_BYTES) &&
    entries.reduce((total, { file }) => total + file.size, 0) <= limit;
  const overLimit = attachments.length > 0 && !fits(attachments);
  const limitMessage = (entries: readonly PersonMessageFile[]) =>
    entries.length > ATTACHMENT_ITEMS
      ? 'Choose up to 5 files.'
      : remote
        ? 'Choose up to 10 MiB of attachments for messages to that machine.'
        : 'Choose up to 25 MiB of attachments, with up to 10 MiB per file.';
  const canSend = phase.t !== 'sending' && !overLimit && to.length > 0 && body.trim().length > 0;
  const attach = (files: FileList | File[]) => {
    if (sending.current || !showFiles || files.length === 0) return;
    const next = [
      ...attachments,
      ...Array.from(files, (file) => ({ id: crypto.randomUUID(), file })),
    ];
    if (!fits(next)) setFileError(limitMessage(next));
    else {
      setFileError('');
      setAttachments(next);
    }
  };

  const send = async () => {
    if (!canSend || sending.current) return;
    sending.current = true;
    setPhase({ t: 'sending' });
    setFileError('');
    const failed = new Set<Handle>();
    const lines: string[] = [];
    const fail = (handle: Handle, reason: string) => {
      const target = rows.find((row) => row.handle === handle);
      const name = target?.personTarget ? target.label : recipientName(handle, display);
      failed.add(handle);
      lines.push(MCP_STR.refused(name, reason));
    };
    const legacy: Handle[] = [];
    try {
      for (const handle of to) {
        const row = targets.find((target) => target.handle === handle);
        if (!row?.personTarget) {
          if (personRecipients.current.has(handle)) fail(handle, REFUSAL_STR.not_permitted);
          else legacy.push(handle);
          continue;
        }
        personRecipients.current.add(handle);
        const draft = { text: body, subject: subject.trim() || undefined, priority, kind };
        const key = JSON.stringify([draft, attachments.map(({ id }) => id)]);
        let attempt = attempts.current.get(handle);
        if (!attempt || attempt.key !== key) {
          attempt = {
            key,
            message: crypto.randomUUID(),
            expiresAt: Date.now() + MAIL_LIFETIME_MS - 120_000,
          };
          attempts.current.set(handle, attempt);
        }
        const result = await sendPersonMessage(
          row.personTarget,
          { ...draft, message: attempt.message },
          attachments,
          attempt.expiresAt,
          ...(queuePersonMail
            ? [
                (request: Parameters<QueuePersonMail>[0]) =>
                  queuePersonMail(request, {
                    agent: row.label,
                    machine: row.machineName ?? 'this computer',
                  }),
              ]
            : []),
        );
        if (!result.ok) {
          if (result.error === 'disk_full' || result.error === 'daily_limit')
            attempts.current.delete(handle);
          fail(
            handle,
            result.message ??
              (result.error === 'no_access' ? REFUSAL_STR.not_permitted : MCP_STR.sendFailed),
          );
        }
      }
      if (legacy.length) {
        let tokens: string[] = [];
        if (attachments.length) {
          const files = await Promise.all(
            attachments.map(async ({ file }) => ({
              name: file.name,
              data: new Uint8Array(await readMessageFile(file)),
            })),
          );
          const reply = await requestHost(
            (requestId) => ({
              type: 'mcp:attachments:pick',
              requestId,
              keep: [],
              remote: legacy.some((handle) => Boolean(parseAddress(handle)?.machine)),
              files,
            }),
            ['mcp:attachmentsPicked'],
            15_000,
          );
          if (reply?.result.ok) {
            tokens = reply.result.files.map(({ token }) => token);
          } else {
            const detail = reply && 'message' in reply.result ? reply.result.message : undefined;
            setFileError(detail ?? 'The files could not be attached.');
            for (const handle of legacy) fail(handle, MCP_STR.sendFailed);
          }
        }
        if (!legacy.some((handle) => failed.has(handle))) {
          const result = await api.send({
            to: legacy,
            body,
            priority,
            kind,
            ...(!threadId && subject.trim() ? { subject: subject.trim() } : {}),
            ...(threadId ? { threadId } : {}),
            ...(tokens.length ? { attachmentTokens: tokens } : {}),
          });
          if (!result) {
            for (const handle of legacy) fail(handle, MCP_STR.noResponse);
          } else if (!result.ok) {
            if (tokens.length && result.error.code === 'invalid_args')
              setFileError(result.error.message);
            for (const handle of legacy) fail(handle, REFUSAL_STR[result.error.code]);
          } else {
            for (const r of result.value.recipients) {
              if (r.status === 'refused')
                fail(r.handle, r.reason ? REFUSAL_STR[r.reason] : MCP_STR.sendFailed);
            }
            if (result.value.recipients.some((r) => r.status !== 'refused'))
              setSentThreadId(result.value.thread_id);
          }
        }
      }
      if (failed.size === 0) {
        sent.current = true;
        clearComposeDraft(draftKey, generation, lastSaved.current);
        if (live.current) onDone();
      } else {
        setTo([...failed]);
        setPhase({ t: 'failed', lines });
      }
    } catch {
      setPhase({ t: 'failed', lines: [MCP_STR.sendFailed] });
    } finally {
      sending.current = false;
    }
  };

  return (
    <form
      className="mcpmsg-compose"
      aria-label={replyTo ? MCP_STR.reply : MCP_STR.newMessage}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onDragOver={(e) => {
        if (!showFiles || sending.current || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(e) => {
        if (!showFiles || !e.dataTransfer.files.length) return;
        e.preventDefault();
        attach(e.dataTransfer.files);
      }}
      onPaste={(e) => {
        if (
          !showFiles ||
          !e.clipboardData.files.length ||
          e.clipboardData.types.includes('text/plain')
        )
          return;
        e.preventDefault();
        attach(e.clipboardData.files);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void send();
        } else if (e.key === 'Escape' && !sending.current) {
          e.preventDefault();
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <fieldset className="mcpmsg-compose__to">
        <legend className="mcpmsg-compose__label">{MCP_STR.recipients}</legend>
        {rows.length > 0 && (
          <input
            type="search"
            className="mcpmsg-compose__input"
            aria-label="Search recipients"
            placeholder="Search recipients"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        {filtered.length === 0 ? (
          <p className="mcpmsg-compose__none">
            {search ? 'No matching recipients' : MCP_STR.noRecipients}
          </p>
        ) : (
          [...new Set(filtered.map((row) => row.group))].map((group) => (
            <div key={group} className="mcpmsg-compose__group">
              {group && <p>{group}</p>}
              {filtered
                .filter((row) => row.group === group)
                .map((row) => (
                  <label key={row.handle} className="mcpmsg-compose__recipient">
                    <input
                      ref={row === rows[0] ? firstRecipientRef : undefined}
                      type="checkbox"
                      checked={to.includes(row.handle)}
                      disabled={phase.t === 'sending'}
                      onChange={(e) => {
                        if (row.personTarget) personRecipients.current.add(row.handle);
                        setTo((cur) =>
                          e.target.checked
                            ? [...cur, row.handle]
                            : cur.filter((h) => h !== row.handle),
                        );
                        setFileError('');
                      }}
                    />
                    <bdi>{row.label}</bdi>
                    {row.machineName && (
                      <span className="mcpmsg-compose__machine">
                        <Monitor size={12} aria-hidden="true" /> <bdi>{row.machineName}</bdi>
                      </span>
                    )}
                  </label>
                ))}
            </div>
          ))
        )}
      </fieldset>
      {!threadId && (
        <div className="mcpmsg-compose__field">
          <label className="mcpmsg-compose__label" htmlFor={ids.subject}>
            {MCP_STR.subject}
          </label>
          <input
            ref={subjectRef}
            id={ids.subject}
            className="mcpmsg-compose__input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </div>
      )}
      <div className="mcpmsg-compose__row">
        <div className="mcpmsg-compose__field">
          <span className="mcpmsg-compose__label" aria-hidden>
            {MCP_STR.priorityLabel}
          </span>
          <Segmented
            label={MCP_STR.priorityLabel}
            value={priority}
            options={PRIORITIES}
            onChange={setPriority}
          />
        </div>
        <div className="mcpmsg-compose__field">
          <span className="mcpmsg-compose__label" aria-hidden>
            {MCP_STR.kindLabel}
          </span>
          <SelectField
            ariaLabel={MCP_STR.kindLabel}
            value={kind}
            options={KINDS}
            onChange={(v) => setKind(v as MessageKind)}
          />
        </div>
      </div>
      <div className="mcpmsg-compose__field">
        <label className="mcpmsg-compose__label" htmlFor={ids.body}>
          {MCP_STR.body}
        </label>
        <textarea
          ref={bodyRef}
          id={ids.body}
          className="mcpmsg-compose__body"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </div>
      {showFiles && (
        <div ref={files} className="mcpmsg-compose__field">
          <div>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.currentTarget.files) attach(e.currentTarget.files);
                e.currentTarget.value = '';
              }}
            />
            <button
              type="button"
              className="iconbtn"
              aria-label="Attach files"
              title="Attach files"
              disabled={phase.t === 'sending'}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={14} aria-hidden="true" />
            </button>
          </div>
          {(overLimit || fileError) && (
            <p className="mcpmsg-compose__error" role="alert">
              {overLimit ? limitMessage(attachments) : fileError}
            </p>
          )}
          {attachments.length > 0 && (
            <ul className="mcpmsg-msg__atts" aria-label="Attached files">
              {attachments.map(({ id, file }) => (
                <li key={id}>
                  <button
                    type="button"
                    data-chip={id}
                    className="mcpmsg-att"
                    disabled={phase.t === 'sending'}
                    aria-label={`Remove attachment ${file.name}`}
                    onClick={() => {
                      setAttachments((previous) => previous.filter((item) => item.id !== id));
                      setFileError('');
                    }}
                  >
                    <bdi>{file.name}</bdi> ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {phase.t === 'failed' && (
        <ul className="mcpmsg-compose__error" role="alert">
          {phase.lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      <div className="mcpmsg-compose__actions">
        <button
          type="submit"
          className="btn btn--primary btn--sm"
          disabled={!canSend}
          title={MCP_STR.composeSendShortcut}
          aria-busy={phase.t === 'sending' || undefined}
        >
          {phase.t === 'sending' && <IconWorking size={12} />}
          {MCP_STR.send}
        </button>
        <button
          type="button"
          className="btn btn--sm"
          onClick={onDone}
          title={MCP_STR.composeCancelShortcut}
          disabled={phase.t === 'sending'}
        >
          {MCP_STR.cancel}
        </button>
      </div>
    </form>
  );
}
