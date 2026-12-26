import { type FileChange, LIBRARY_FILE_BYTES } from '@conduit/protocol/network/library';
import { hasSecretBytes, safeLibraryPath } from '@conduit/protocol/network/library-policy';
import { countNoun } from '@conduit/workspace/menu-selection';
import { Check, KeyRound as IconKeyRound, Upload as IconUpload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Roles } from './access';
import type { Open } from './changes';
import { Dialog, useLibrary } from './common';
import type { Entry } from './data';
import type { FolderMachine } from './folder-machines';
import type { FolderPreview } from './machine';
import { shown } from './shown';
import { useProposal } from './use-proposal';

type Props = { open: Open; close(): void };
export function AddFolder({
  preview,
  on,
  close,
  open,
}: Props & { preview: FolderPreview; on: FolderMachine }) {
  const { api, dir, run, canApprove, busy, refresh } = useLibrary();
  const [roles, set] = useState(preview.agentRoles);
  const skills = preview.files.filter((p) => p.endsWith('SKILL.md')).length;
  const instructions = preview.files.filter((p) => /(^|\/)(CLAUDE|AGENTS)\.md$/.test(p)).length;
  const notes = preview.files.length - skills - instructions;
  const add = () =>
    run(async () => {
      const changes = await api.connectFolder(on.calls, preview, roles, dir.me);
      close();
      refresh();
      if (!canApprove) {
        if (changes[0]) open(changes[0], changes.length > 1);
        return;
      }
      for (const [i, change] of changes.entries()) {
        try {
          await api.approveShown(change);
        } catch (error) {
          open(change, i + 1 < changes.length);
          throw error;
        }
      }
      refresh();
    });
  return (
    <Dialog
      title={`Add ${shown(preview.name)}${on.browse ? ` from ${shown(on.browse.name)}` : ''}`}
      close={close}
      actions={
        <button
          className="btn btn--primary"
          aria-label="Add to Library"
          disabled={busy || !preview.files.length}
          onClick={add}
        >
          {canApprove && <IconKeyRound size={14} />}Add
        </button>
      }
    >
      <div className="lib-pair">
        <details className="lib-box">
          <summary title={`${preview.total.toLocaleString()} bytes`}>
            <Check size={15} className="lib-ok" />
            <div>{countNoun(skills, 'skill', 'skills')}</div>
            <div>{countNoun(instructions, 'instruction file', 'instruction files')}</div>
            <div>{countNoun(notes, 'note', 'notes')}</div>
          </summary>
          <div>{preview.total.toLocaleString()} bytes</div>
          {preview.files.map((file) => (
            <div key={file}>{shown(file)}</div>
          ))}
        </details>
        <details className="lib-box">
          <summary>
            <X size={15} />
            {preview.excluded.slice(0, 3).map((e) => (
              <div key={e.path}>{shown(e.path)}</div>
            ))}
          </summary>
          {preview.excluded.map((e) => (
            <div key={e.path}>
              {shown(e.path)} · {e.reason.replaceAll('_', ' ')}
            </div>
          ))}
        </details>
      </div>
      <strong>Access</strong>
      <Roles roles={roles} set={set} />
      <span className="lib-muted">Conduit Cloud keeps a readable copy.</span>
    </Dialog>
  );
}
export function Editor({
  entry,
  initial = '',
  upload,
  close,
  open,
}: Props & { entry?: Entry; initial?: string; upload?: boolean }) {
  const { entries, head, busy, run } = useLibrary();
  const [path, setPath] = useState(entry?.path ?? ''),
    [text, edit] = useState(initial),
    [reason, setReason] = useState(''),
    [file, setFile] = useState<File>();
  const picker = useRef<HTMLInputElement>(null);
  const { propose, note } = useProposal(open, close);
  const [base] = useState(head?.n ?? 0);
  const submit = () =>
    run(async () => {
      if (!safeLibraryPath(path)) throw Error('Choose a different file name.');
      if (!entry && entries.some((e) => e.path === path)) throw Error('This file already exists.');
      if (file && file.size > LIBRARY_FILE_BYTES) throw Error('Files can be up to 1 MB.');
      const bytes = file
        ? new Uint8Array(await file.arrayBuffer())
        : new TextEncoder().encode(text);
      if (bytes.length > LIBRARY_FILE_BYTES || hasSecretBytes(bytes))
        throw Error(`Cannot add ${shown(path)}`);
      let content: { text: string } | { base64: string };
      try {
        content = {
          text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
        };
      } catch {
        let raw = '';
        for (const b of bytes) raw += String.fromCharCode(b);
        content = { base64: btoa(raw) };
      }
      const put: FileChange = { kind: 'put', path, previous: entry?.oid ?? null, content };
      await propose(base, [put], reason);
    });
  return (
    <Dialog
      title={entry ? 'Edit' : upload ? 'Upload' : 'New file'}
      close={close}
      wide
      actions={
        <button
          className="btn btn--primary"
          onClick={submit}
          disabled={busy || !path || (!!upload && !file)}
        >
          Propose
        </button>
      }
    >
      {upload && (
        <>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label="Upload"
            onChange={(e) => {
              const next = e.target.files?.[0];
              setFile(next);
              if (next && !entry) setPath(next.name);
            }}
          />
          <button type="button" className="btn lib-file" onClick={() => picker.current?.click()}>
            <IconUpload size={14} aria-hidden />
            {file ? shown(file.name) : 'Choose file'}
          </button>
        </>
      )}
      <input
        className="modal__input"
        value={path}
        readOnly={!!entry}
        placeholder="Path"
        aria-label="Path"
        onChange={(e) => setPath(e.target.value)}
      />
      {!upload && (
        <textarea
          className="modal__input"
          aria-label="Content"
          rows={12}
          value={text}
          onChange={(e) => edit(e.target.value)}
        />
      )}
      <input
        className="modal__input"
        value={reason}
        placeholder="Reason"
        aria-label="Reason"
        maxLength={2000}
        onChange={(e) => setReason(e.target.value)}
      />
      {note && <span role="status">{note}</span>}
      {!head && <span className="lib-muted">Conduit Cloud keeps a readable copy.</span>}
    </Dialog>
  );
}
