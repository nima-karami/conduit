import { Eye, EyeOff, SendHorizontal, X } from 'lucide-react';
import { useRef, useState, useSyncExternalStore } from 'react';
import { useSurface } from '../motion/surfaces';
import { terminalControl } from './terminal-control';
import './terminal-unsent.css';

const KEYS: Record<string, string> = {
  '\r': '⏎',
  '\n': '⏎',
  '\t': '⇥',
  '\x7f': '⌫',
  '\b': '⌫',
  '\x1b[A': '↑',
  '\x1b[B': '↓',
  '\x1b[C': '→',
  '\x1b[D': '←',
  '\x1b[200~': '',
  '\x1b[201~': '',
};

/** A paste can be megabytes: all of it is kept, this much of it is drawn. */
const DRAWN = 2000;

/** What was typed, with the keys that print nothing drawn as keys. */
function typedPreview(data: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the keys being drawn.
  return data.replace(/\x1b\[20[01]~|\x1b\[[A-D]|[\x00-\x1f\x7f]/g, (key) => {
    const code = key.charCodeAt(0);
    return KEYS[key] ?? (code === 27 ? '⎋' : `^${String.fromCharCode(code + 64)}`);
  });
}

interface Props {
  sessionId: string;
  /** Its program is over, so there is nothing to send to. */
  ended: boolean;
  /** It takes input right now. */
  ready: boolean;
  onSent(): void;
}

export function TerminalUnsent(props: Props) {
  const data = useSyncExternalStore(terminalControl.subscribe, () =>
    terminalControl.unsent(props.sessionId),
  );
  // Its own component, so the next text to be kept starts hidden again.
  return data ? <Notice {...props} data={data} /> : null;
}

/** Hidden until asked for: it can be a password, and the screen can be shared. */
function Notice({ sessionId, ended, ready, onSent, data }: Props & { data: string }) {
  const [shown, setShown] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  useSurface(card, {
    id: `unsent:${sessionId}`,
    layer: 'menu',
    home: 'main',
    shows: shown ? 'text' : '',
  });
  const more = data.length - DRAWN;
  const toggle = shown ? 'Hide' : 'Show';
  return (
    <div ref={card} className="terminal-unsent">
      <div className="terminal-unsent__row">
        <span className="terminal-unsent__label" role="status">
          May not have arrived
        </span>
        <button
          type="button"
          className="iconbtn"
          title={toggle}
          aria-label={toggle}
          onClick={() => setShown(!shown)}
        >
          {shown ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
        </button>
        {!ended && (
          <button
            type="button"
            className="iconbtn"
            title="Send again"
            aria-label="Send again"
            disabled={!ready}
            onClick={() => {
              terminalControl.sendUnsent(sessionId);
              onSent();
            }}
          >
            <SendHorizontal size={14} aria-hidden />
          </button>
        )}
        <button
          type="button"
          className="iconbtn"
          title="Discard"
          aria-label="Discard"
          onClick={() => terminalControl.forgetUnsent(sessionId)}
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      {/* It scrolls, so the keyboard has to reach it. */}
      {shown && (
        <section className="terminal-unsent__text" aria-label="Kept text" tabIndex={0}>
          <code>{typedPreview(data.slice(0, DRAWN))}</code>
          {more > 0 && (
            <span className="terminal-unsent__more"> +{more.toLocaleString()} more characters</span>
          )}
        </section>
      )}
    </div>
  );
}
