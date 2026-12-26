import { TERMINAL_INPUT_CHARS } from '@conduit/protocol/network/channel-messages';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { Terminal } from '@xterm/xterm';
import { type PointerEvent, useRef, useState, useSyncExternalStore } from 'react';
import { requestHost } from '../host-request';
import { keepToastsAbove } from '../overlays/toast-side';
import { useDirectory } from '../shell/seams';
import { terminalControl } from './terminal-control';
import './phone-terminal-input.css';

const PHONE_KEYS = [
  { id: 'Escape', label: 'Esc', name: 'Escape' },
  { id: 'Tab', label: 'Tab', name: 'Tab' },
  { id: 'Control', label: 'Ctrl', name: 'Control' },
  { id: 'ArrowUp', label: '↑', name: 'Arrow up' },
  { id: 'ArrowDown', label: '↓', name: 'Arrow down' },
  { id: 'ArrowLeft', label: '←', name: 'Arrow left' },
  { id: 'ArrowRight', label: '→', name: 'Arrow right' },
] as const;

const ARROWS = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D' };

export function phoneKeyData(key: string, control: boolean, applicationCursor: boolean): string {
  if (key === 'Escape') return '\x1b';
  if (key === 'Tab') return control ? '\x1b[27;5;9~' : '\t';
  if (Object.hasOwn(ARROWS, key)) {
    const tail = ARROWS[key as keyof typeof ARROWS];
    if (control) return `\x1b[1;5${tail}`;
    return applicationCursor ? `\x1bO${tail}` : `\x1b[${tail}`;
  }
  if (control && /^[a-z@\x20-\x20[\]\\^_]$/i.test(key))
    return String.fromCharCode(key.toUpperCase().charCodeAt(0) & 31);
  return '';
}

export function phonePasteData(text: string, bracketed: boolean): string {
  const prepared = text.replace(/\r?\n/g, '\r');
  return bracketed ? `\x1b[200~${prepared}\x1b[201~` : prepared;
}

export function PhoneTerminalInput({
  sessionId,
  drafts,
  visible,
  needsControl,
  enabled,
  terminal,
}: {
  sessionId: string;
  drafts?: Map<string, string>;
  visible: boolean;
  needsControl: boolean;
  enabled: boolean;
  terminal(): {
    modes: Pick<Terminal['modes'], 'bracketedPasteMode' | 'applicationCursorKeysMode'>;
    options: Pick<Terminal['options'], 'ignoreBracketedPasteMode'>;
    input: Terminal['input'];
  } | null;
}) {
  const directory = useDirectory();
  const ready = useSyncExternalStore(terminalControl.subscribe, () =>
    terminalControl.submitReady(sessionId),
  );
  const [draft, setDraft] = useState(() => drafts?.get(sessionId) ?? '');
  const [control, setControl] = useState(false);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const edited = useRef(0);
  const [status, setStatus] = useState('');
  const { machine, id } = split(sessionId);
  const on = directory?.machines.find((entry) => entry.id === machine);
  const access = directory?.sessions.find(
    (entry) => entry.machine === machine && entry.session === id,
  )?.access;
  const viewOnly = machine !== null && access === 'view' && on?.owner !== directory?.me;
  const showInput = visible && !needsControl && !viewOnly;
  if (!showInput) return null;

  async function submit() {
    if (!draft || inFlight.current) return;
    inFlight.current = true;
    const revision = edited.current;
    setSending(true);
    setControl(false);
    setStatus('');
    try {
      const term = terminal();
      const result =
        enabled && ready && term
          ? (
              await requestHost(
                (requestId) => ({
                  type: 'term:submit',
                  sessionId,
                  requestId,
                  data: phonePasteData(
                    draft,
                    term.modes.bracketedPasteMode && !term.options.ignoreBracketedPasteMode,
                  ),
                }),
                ['term:submitted'],
                15_000,
              )
            )?.status
          : 'unavailable';
      if (result === 'sent') {
        if (edited.current === revision && (!drafts || drafts.get(sessionId) === draft)) {
          drafts?.delete(sessionId);
          setDraft('');
        }
      } else
        setStatus(
          result === 'interrupted'
            ? 'Sent without Enter'
            : result === 'unavailable'
              ? 'Not sent'
              : result === 'needs_update'
                ? `Update Conduit on ${on?.name ?? 'this machine'} to use Send`
                : 'May not have been sent',
        );
    } catch {
      setStatus('May not have been sent');
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  function keyPress(key: string, control: boolean): boolean {
    const term = terminal();
    if (!term || !enabled) return false;
    const data = phoneKeyData(key, control, term.modes.applicationCursorKeysMode);
    if (!data) return false;
    term.input(data, true);
    return true;
  }

  function typeKey(key: string) {
    if (key === 'Control') {
      setControl(!control);
      return;
    }
    if (enabled) keyPress(key, control);
    setControl(false);
  }

  function keepTypingFocus(event: PointerEvent<HTMLButtonElement>) {
    if (
      event.currentTarget.form?.contains(document.activeElement) &&
      document.activeElement instanceof HTMLTextAreaElement
    )
      event.preventDefault();
  }

  return (
    <form
      ref={keepToastsAbove}
      className="phone-terminal-input"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="phone-terminal-input__keys" role="group" aria-label="Terminal keys">
        {PHONE_KEYS.map(({ id, label, name }) => (
          <button
            key={id}
            type="button"
            aria-label={name}
            disabled={!enabled}
            aria-pressed={id === 'Control' ? control : undefined}
            onPointerDown={keepTypingFocus}
            onClick={() => typeKey(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="phone-terminal-input__entry">
        <textarea
          rows={1}
          maxLength={TERMINAL_INPUT_CHARS - 12}
          aria-label="Terminal message"
          placeholder="Type or dictate"
          value={draft}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            const text = event.currentTarget.value;
            const put = (event.nativeEvent as InputEvent).data;
            if (control && put && put.length === 1) {
              setControl(false);
              if (enabled && keyPress(put, true)) return;
            }
            edited.current += 1;
            if (text) drafts?.set(sessionId, text);
            else drafts?.delete(sessionId);
            setDraft(text);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <button
          type="submit"
          disabled={!enabled || !ready || !draft || sending}
          onPointerDown={keepTypingFocus}
        >
          Send
        </button>
      </div>
      {status && (
        <span role="status" className="phone-terminal-input__status">
          {status}
        </span>
      )}
    </form>
  );
}
