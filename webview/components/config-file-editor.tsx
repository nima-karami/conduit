import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CONFIG_FILE_MAX_BYTES,
  type ConfigFile,
  type ConfigResult,
} from '../../src/contracts/machine-config';
import { subscribe } from '../bridge';
import type { SettingsTarget } from '../settings-target';
import { ConflictLine } from './conflict-line';

type FileView = Extract<ConfigResult, { op: 'file' }>;
const FILE_NAMES: Record<ConfigFile, string> = {
  agents: 'agents.json',
  limits: 'limit-rules.json',
};
const seen = new Map<string, FileView>();

export function ConfigFileEditor({
  file,
  target,
  onDirtyChange,
}: {
  file: ConfigFile;
  target: Pick<SettingsTarget, 'machine' | 'state' | 'config'>;
  onDirtyChange?(dirty: boolean): void;
}) {
  const machineId = target.machine?.machineId;
  const machine = target.machine?.name ?? '';
  const key = `${machineId}/${file}`;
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
  const usable = connected && target.state.kind !== 'old';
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
    if (!usable || !machineId || edited.current) return;
    const id = ++readId.current;
    const reply = await active.current.config({ op: 'file.get', file });
    if (!mounted.current || readId.current !== id || edited.current) return;
    if (reply.ok && reply.result.op === 'file') {
      seen.set(key, reply.result);
      setBase(reply.result);
      setText(reply.result.text);
      setReadError('');
    } else {
      setReadError(reply.ok ? 'The machine returned an unexpected file.' : reply.message);
    }
  }, [file, key, machineId, usable]);

  useEffect(() => {
    void load();
    const unsubscribe = subscribe((event) => {
      if (
        event.type === 'remote:configChanged' &&
        event.machineId === machineId &&
        event.revs[file]
      ) {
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
    if (!usable || saving || !base) return;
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
    <section className="config-file-editor">
      <label htmlFor={`config-file-${file}`}>{FILE_NAMES[file]}</label>
      <textarea
        id={`config-file-${file}`}
        spellCheck={false}
        value={text}
        disabled={!usable || !base || saving}
        placeholder={usable && !base && !readError ? 'Loading…' : undefined}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      <div className="config-file-editor__actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={!usable || !dirty || saving || conflict !== undefined}
          onClick={() => {
            if (base) void save(base.rev);
          }}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {readError && (
          <span role="status">
            {readError}{' '}
            <button
              type="button"
              className="btn btn--sm"
              disabled={!usable}
              onClick={() => void load()}
            >
              Try again
            </button>
          </span>
        )}
      </div>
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
