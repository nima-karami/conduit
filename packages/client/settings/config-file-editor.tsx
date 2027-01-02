import {
  CONFIG_FILE_MAX_BYTES,
  type ConfigFile,
  type ConfigResult,
} from '@conduit/workspace/contracts/machine-config';
import { useCallback, useEffect, useRef, useState } from 'react';
import { personAsks, subscribe } from '../bridge';
import { IconWorking } from '../loading/loading';
import { ConflictLine } from '../source-control/conflict-line';
import type { SettingsTarget } from './settings-target';

type FileView = Extract<ConfigResult, { op: 'file' }>;
const FILE_NAMES: Record<ConfigFile, string> = {
  agents: 'agents.json',
};
const seen = new Map<string, FileView>();

export function ConfigFileEditor({
  file,
  target,
  onDirtyChange,
  writable = true,
}: {
  file: ConfigFile;
  target: Pick<SettingsTarget, 'machine' | 'state' | 'config'>;
  onDirtyChange?(dirty: boolean): void;
  writable?: boolean;
}) {
  // A null machine is this computer.
  const machineId = target.machine?.machineId ?? null;
  const machine = target.machine?.name ?? null;
  const key = `${machineId ?? 'local'}/${file}`;
  const [base, setBase] = useState(() => seen.get(key));
  const [text, setText] = useState(() => seen.get(key)?.text ?? '');
  const [conflict, setConflict] = useState<FileView>();
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [saving, setSaving] = useState(false);
  const readId = useRef(0);
  const mounted = useRef(false);
  const active = useRef(target);
  active.current = target;
  const connected = target.machine?.state === 'up' || target.machine?.state === 'degraded';
  const usable = target.machine === null || (connected && target.state.kind !== 'old');
  const dirty = base !== undefined && text !== base.text;
  const edited = useRef(false);
  edited.current = dirty || saving;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const load = useCallback(async () => {
    if (!usable || edited.current) return;
    const id = ++readId.current;
    const wanted = () => mounted.current && readId.current === id && !edited.current;
    const reply = await active.current.config({ op: 'file.get', file }, wanted);
    if (!wanted()) return;
    if (reply.ok && reply.result.op === 'file') {
      seen.set(key, reply.result);
      setBase(reply.result);
      setText(reply.result.text);
      setReadError('');
    } else {
      setReadError(reply.ok ? 'The machine returned an unexpected file.' : reply.message);
    }
  }, [file, key, usable]);

  useEffect(() => {
    void load();
    const unsubscribe = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs[file]) {
        void load();
      }
    });
    return () => {
      readId.current += 1;
      unsubscribe();
    };
  }, [file, load, machineId]);

  function acceptFile(next: FileView) {
    seen.set(key, next);
    setBase(next);
    setText(next.text);
    setConflict(undefined);
    setError('');
  }

  async function save(rev: string, refreshFirst = false): Promise<void> {
    if (!usable || !writable || saving || !base) return;
    try {
      if (!Array.isArray(JSON.parse(text))) {
        setError(`${FILE_NAMES[file]} must contain a JSON list.`);
        return;
      }
    } catch {
      setError(`${FILE_NAMES[file]} must contain a valid JSON list.`);
      return;
    }
    if (new TextEncoder().encode(text).byteLength > CONFIG_FILE_MAX_BYTES) {
      setError(`${FILE_NAMES[file]} exceeds 256 KiB.`);
      return;
    }
    setSaving(true);
    setError('');
    setConflict(undefined);
    try {
      if (refreshFirst) {
        const read = await active.current.config({ op: 'file.get', file });
        if (!mounted.current) return;
        if (!read.ok || read.result.op !== 'file') {
          setError(read.ok ? 'The machine returned an unexpected file.' : read.message);
          return;
        }
        if (read.result.text === text) {
          acceptFile(read.result);
          return;
        }
        if (read.result.rev !== rev) {
          setConflict(read.result);
          return;
        }
      }
      const reply = await active.current.config({ op: 'file.set', file, baseRev: rev, text });
      if (!mounted.current) return;
      if (reply.ok && reply.result.op === 'file') {
        acceptFile(reply.result);
      } else if (!reply.ok && reply.error === 'stale' && reply.current?.op === 'file') {
        setConflict(reply.current);
      } else {
        setError(reply.ok ? 'The machine returned an unexpected result.' : reply.message);
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  return (
    <section className="config-file-editor" data-setting={FILE_NAMES[file]} tabIndex={-1}>
      <div className="config-file-editor__actions">
        <label htmlFor={`config-file-${file}`}>{FILE_NAMES[file]}</label>
        <button
          type="button"
          className={dirty ? 'btn btn--primary' : 'btn'}
          disabled={!usable || !writable || !dirty || saving || conflict !== undefined}
          aria-busy={saving || undefined}
          onClick={() => {
            if (base) void save(base.rev);
          }}
        >
          {saving && <IconWorking size={14} />}
          {dirty ? 'Save' : 'Saved'}
        </button>
        {readError && (
          <span role="status">
            {readError}{' '}
            <button
              type="button"
              className="btn btn--sm"
              disabled={!usable}
              onClick={() => {
                if (machineId) personAsks(machineId);
                void load();
              }}
            >
              Try again
            </button>
          </span>
        )}
      </div>
      <textarea
        id={`config-file-${file}`}
        spellCheck={false}
        value={text}
        disabled={!usable || !writable || !base || saving}
        placeholder={usable && !base && !readError ? 'Loading…' : undefined}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      {conflict && (
        <ConflictLine
          machine={machine}
          state={{
            kind: 'stale',
            current: null,
            onApplyMine: () => void save(conflict.rev),
            onUseTheirs: () => acceptFile(conflict),
          }}
        />
      )}
      {error && base && (
        <ConflictLine
          machine={machine}
          state={{
            kind: 'unsaved',
            message: error,
            onTryAgain: () => void save(base.rev, true),
          }}
        />
      )}
    </section>
  );
}
