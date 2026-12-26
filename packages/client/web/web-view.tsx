import { split } from '@conduit/workspace/contracts/machine-id';
import { normalizeUrl } from '@conduit/workspace/web-url';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { isBrowserShell, openExternal, requestLocalhost, subscribe } from '../bridge';
import { useFocusTargetRef } from '../editor/focus-targets';
import { IconChevron, IconClose, IconExternal, IconRefreshCw } from '../icons';
import { useDirectory } from '../shell/seams';
import { LoadFailure } from './load-failure';
import { RemoteLocalhostView } from './remote-localhost-view';
import {
  didPersonAsk,
  localhostAddress,
  onPersonAsked,
  personAsked,
  type WebTarget,
  webAgent,
  webTarget,
} from './web-target';

/** The subset of Electron's `<webview>` element API this component drives. */
interface WebviewElement extends HTMLElement {
  src: string;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  getWebContentsId(): number;
}

interface FailEvent extends Event {
  errorCode: number;
  errorDescription: string;
  validatedURL: string;
  isMainFrame: boolean;
}

type WebViewProps = {
  url: string;
  /** The agent the tab belongs to. */
  sessionId?: string | undefined;
  /** Its (tab, group) focus key: a landing focuses this host, never the guest page (spec
   *  2026-10-30-conduit-mcp-app-control §2.1 "Focus"). */
  focusKey?: string;
  onTitle?: (title: string) => void;
  /** The guest took focus. A click into the page fires no focus event in the host document, not
   *  even on the <webview> itself; the host window blurs with the <webview> as its active element
   *  (measured, split-editor plan Decisions Needed #4). */
  onGuestFocus?: () => void;
  /** A link open in the page that the host already vetted against a real gesture (specs
   *  2026-09-22-middle-click-new-tab S14, 2026-09-23-web-blank-link). */
  onOpenLink?: (url: string, background: boolean) => void;
};

/** A tab's web page, loaded from where its agent's address means (web-target.ts). */
export function WebView(props: WebViewProps) {
  if (split(props.sessionId ?? '').machine !== null) return <AgentWebView {...props} />;
  return isBrowserShell() ? <PageLink {...props} /> : <PageView {...props} />;
}

const REFUSALS = {
  view_only: () => 'You need Control to open this page',
  offline: (machine: string) => `${machine} is offline`,
  https: () => 'Pages on another machine open over http',
};
type Refusal = keyof typeof REFUSALS;

function refusalOf(answer: Awaited<ReturnType<typeof requestLocalhost>>): Refusal {
  const why = answer.ok && 'refused' in answer.value ? answer.value.refused : null;
  return why === 'no_access' ? 'view_only' : 'offline';
}

function AgentWebView(props: WebViewProps) {
  const sessionId = props.sessionId ?? '';
  const agent = webAgent(sessionId, useDirectory());
  const [asked, setAsked] = useState(props.url);
  const [attempt, setAttempt] = useState(0);
  // A page that was closed for a reason stays closed until the person asks again.
  const [lost, setLost] = useState<Refusal | null>(null);
  const [offer, setOffer] = useState<{ wanted: string; partition: string } | null>(null);
  const target = webTarget(asked, agent);
  const clicked = useSyncExternalStore(onPersonAsked, () => didPersonAsk(sessionId, asked));
  if (target.kind === 'refused' && lost !== target.reason) setLost(target.reason);
  const reason = target.kind === 'refused' ? target.reason : lost;
  const wanted =
    !reason && !isBrowserShell() && target.kind === 'localhost'
      ? JSON.stringify([target.machine, target.session, attempt])
      : null;

  useEffect(() => {
    if (!wanted) return;
    const [machine, session] = JSON.parse(wanted) as [string, string, number];
    let current = true;
    void requestLocalhost(machine, session).then((answer) => {
      if (!current) return;
      if (answer.ok && 'partition' in answer.value)
        setOffer({ wanted, partition: answer.value.partition });
      else setLost(refusalOf(answer));
    });
    return () => {
      current = false;
    };
  }, [wanted]);

  // A grant can end while the directory reads the same, and the proxy then answers with nothing.
  async function renew() {
    if (!agent) return false;
    const answer = await requestLocalhost(agent.machine, agent.session);
    if (answer.ok && 'partition' in answer.value) return true;
    setLost(refusalOf(answer));
    return false;
  }
  function ask(url: string) {
    personAsked(sessionId, url);
    setAsked(url);
    setLost(null);
  }
  /** What a page already showing loads for a typed address; null when it has to be replaced. */
  function resolve(url: string) {
    const next = webTarget(url, agent);
    ask(url);
    return next.kind === target.kind && next.kind !== 'refused' ? next.url : null;
  }

  const name = agent?.name ?? '';
  if (reason)
    return (
      <Chrome {...props} address={asked} machine={name} onAsk={ask}>
        <div className="webview__error" role="status">
          <p className="webview__error-title">{REFUSALS[reason](name)}</p>
          {reason !== 'https' && (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                setLost(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </button>
          )}
        </div>
      </Chrome>
    );
  if (target.kind !== 'localhost') {
    if (isBrowserShell()) return <PageLink {...props} url={asked} />;
    if (target.kind === 'direct' && target.byClick && !clicked)
      return <PageLink {...props} url={asked} onOpen={() => ask(asked)} />;
    return <PageView key="direct" {...props} url={asked} resolve={resolve} />;
  }
  if (isBrowserShell())
    return <BrowserPage key={attempt} {...props} target={target} machine={name} onAsk={ask} />;
  if (offer && offer.wanted === wanted)
    return (
      <PageView
        key={offer.partition}
        {...props}
        url={target.url}
        resolve={resolve}
        agentPage={{ partition: offer.partition, machine: name, renew }}
      />
    );
  return <Chrome {...props} address={target.url} machine={name} onAsk={ask} />;
}

/** Whose `localhost` the address beside it is. */
function MachineName({ name }: { name: string }) {
  return (
    <span className="webview__machine" title={name}>
      {name}
    </span>
  );
}

/** The address bar over anything that is not a `<webview>`: a message, a link or a frame. */
function Chrome({
  focusKey,
  address,
  machine,
  onAsk,
  onReload,
  children,
}: Pick<WebViewProps, 'focusKey'> & {
  address: string;
  machine: string;
  onAsk: (url: string) => void;
  onReload?: () => void;
  children?: ReactNode;
}) {
  const focusRef = useFocusTargetRef<HTMLDivElement>(focusKey);
  const { agents, shown } = describeAddress(address);
  const [value, setValue] = useState(shown);
  useEffect(() => setValue(shown), [shown]);
  return (
    <div className="webview" ref={focusRef} tabIndex={-1}>
      <div className="webview__bar">
        {onReload && (
          <button type="button" className="iconbtn webview__btn" title="Reload" onClick={onReload}>
            <IconRefreshCw size={15} />
          </button>
        )}
        <input
          className="webview__address"
          aria-label="Address"
          value={value}
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            const next = normalizeUrl(value);
            if (next) onAsk(next);
            else setValue(shown);
          }}
          onFocus={(e) => e.target.select()}
        />
        {agents && <MachineName name={machine} />}
      </div>
      <div className="webview__body">{children}</div>
    </div>
  );
}

/** Whether an address means the agent's machine, and how the bar then writes it. */
function describeAddress(url: string) {
  const at = URL.canParse(url) ? new URL(url) : null;
  const agents = at !== null && at.protocol === 'http:' && at.hostname === 'localhost';
  return { agents, shown: agents ? localhostAddress(url) : url };
}

function BrowserPage({
  target,
  machine,
  onAsk,
  onTitle,
  focusKey,
}: WebViewProps & {
  target: Extract<WebTarget, { kind: 'localhost' }>;
  machine: string;
  onAsk: (url: string) => void;
}) {
  const [reloads, setReloads] = useState(0);
  return (
    <Chrome
      focusKey={focusKey}
      address={target.url}
      machine={machine}
      onAsk={(url) => {
        onAsk(url);
        setReloads((n) => n + 1);
      }}
      onReload={() => setReloads((n) => n + 1)}
    >
      <RemoteLocalhostView key={reloads} target={target} onTitle={onTitle} />
    </Chrome>
  );
}

/** An address that waits for the person's click: a browser opens a new tab on nothing else. On
 *  Desktop, `onOpen` loads it in this tab instead. */
function PageLink({ url, focusKey, onOpen }: WebViewProps & { onOpen?: () => void }) {
  const focusRef = useFocusTargetRef<HTMLDivElement>(focusKey);
  const href = normalizeUrl(url);
  return (
    <div className="webview" ref={focusRef} tabIndex={-1}>
      <div className="webview__body">
        <div className="webview__error">
          {href && (
            <a
              className="webview__link"
              href={href}
              title={onOpen ? 'Open' : 'Open in a new tab'}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                if (!onOpen) return;
                event.preventDefault();
                onOpen();
              }}
            >
              {href}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * In-app browser tab over an Electron `<webview>` guest. The guest runs isolated (host
 * hardening in apps/desktop/main/main.ts `will-attach-webview`); this component only ever sets a
 * `normalizeUrl`-approved http(s) URL as `src`. State the page changes itself (in-page
 * link clicks) is NOT written back to `src`, so a parent re-render never reloads the page.
 */
function PageView({
  url,
  onTitle,
  onOpenLink,
  onGuestFocus,
  focusKey,
  agentPage,
  resolve,
}: WebViewProps & {
  /** The agent's `localhost`, reached through the partition's proxy. */
  agentPage?: { partition: string; machine: string; renew: () => Promise<boolean> };
  resolve?: (url: string) => string | null;
}) {
  const ref = useRef<WebviewElement | null>(null);
  const hostFocusRef = useFocusTargetRef<HTMLDivElement>(focusKey);
  // The failure panel unmounts the <webview> and Retry mounts a NEW one (a new guest), so every
  // listener below is keyed on the live element, not bound once to the first.
  const [frame, setFrame] = useState<WebviewElement | null>(null);
  const frameRef = useCallback((node: WebviewElement | null) => {
    ref.current = node;
    setFrame(node);
  }, []);
  // Host messages name the guest by webContents id; only this guest's are ours.
  const guestIdRef = useRef<number | null>(null);
  const onOpenLinkRef = useRef(onOpenLink);
  onOpenLinkRef.current = onOpenLink;
  // `src` only changes on an explicit navigate (address bar / retry) — never on the
  // guest's own navigation — so the element doesn't reload underneath the user.
  const [src, setSrc] = useState(url);
  const written = useCallback(
    (next: string) => (agentPage ? describeAddress(next).shown : next),
    [agentPage],
  );
  const [address, setAddress] = useState(() => written(url));
  const [loading, setLoading] = useState(true);
  const [canBack, setCanBack] = useState(false);
  const [canFwd, setCanFwd] = useState(false);
  const [failure, setFailure] = useState<{ code: number; desc: string; url: string } | null>(null);

  const syncNav = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanBack(el.canGoBack());
    setCanFwd(el.canGoForward());
  }, []);

  useEffect(() => {
    const el = frame;
    if (!el) return;

    const onStart = () => {
      setLoading(true);
      setFailure(null);
    };
    const onStop = () => {
      setLoading(false);
      syncNav();
    };
    const onTitleUpdated = (e: Event) => {
      const title = (e as Event & { title?: string }).title;
      if (title) onTitle?.(title);
    };
    const onNavigate = (e: Event) => {
      const next = (e as Event & { url?: string }).url ?? el.getURL();
      setAddress(written(next));
      syncNav();
    };
    const onFail = (e: Event) => {
      const f = e as FailEvent;
      // Ignore sub-frame failures and user-aborted loads (-3); only surface a real,
      // top-level navigation failure as the in-tab error panel.
      if (!f.isMainFrame || f.errorCode === -3) return;
      setLoading(false);
      setFailure({ code: f.errorCode, desc: f.errorDescription, url: f.validatedURL || src });
    };

    el.addEventListener('did-start-loading', onStart);
    el.addEventListener('did-stop-loading', onStop);
    el.addEventListener('page-title-updated', onTitleUpdated);
    el.addEventListener('did-navigate', onNavigate);
    el.addEventListener('did-navigate-in-page', onNavigate);
    el.addEventListener('did-fail-load', onFail);
    const onHostBlur = () => {
      if (document.activeElement === el) onGuestFocus?.();
    };
    window.addEventListener('blur', onHostBlur);
    return () => {
      window.removeEventListener('blur', onHostBlur);
      el.removeEventListener('did-start-loading', onStart);
      el.removeEventListener('did-stop-loading', onStop);
      el.removeEventListener('page-title-updated', onTitleUpdated);
      el.removeEventListener('did-navigate', onNavigate);
      el.removeEventListener('did-navigate-in-page', onNavigate);
      el.removeEventListener('did-fail-load', onFail);
    };
  }, [frame, onTitle, onGuestFocus, syncNav, src, written]);

  useEffect(() => {
    const el = frame;
    if (!el) return;
    // `did-attach` is the earliest point the id is valid; `dom-ready` re-adopts it in case the
    // attach event was missed.
    const adopt = () => {
      guestIdRef.current = el.getWebContentsId();
    };
    el.addEventListener('did-attach', adopt);
    el.addEventListener('dom-ready', adopt);
    return () => {
      el.removeEventListener('did-attach', adopt);
      el.removeEventListener('dom-ready', adopt);
      guestIdRef.current = null;
    };
  }, [frame]);

  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'web:openTab') return;
        if (guestIdRef.current === null || msg.guestId !== guestIdRef.current) return;
        const normalized = normalizeUrl(msg.url);
        if (normalized) onOpenLinkRef.current?.(normalized, msg.background);
      }),
    [],
  );

  /** Loads, or reloads, once an agent's page is known to still be granted. */
  const granted = async (load: () => void) => {
    if (!agentPage || (await agentPage.renew())) load();
  };

  const navigate = (raw: string) => {
    const typed = normalizeUrl(raw);
    if (!typed) {
      // Invalid entry — reset the field to the live URL, don't navigate anywhere.
      setAddress(written(ref.current?.getURL() ?? src));
      return;
    }
    const next = resolve ? resolve(typed) : typed;
    if (next === null) return;
    setFailure(null);
    setAddress(written(next));
    void granted(() => {
      if (next === src) ref.current?.reload();
      else setSrc(next);
    });
  };

  return (
    <div className="webview" ref={hostFocusRef} tabIndex={-1}>
      <div className="webview__bar">
        <button
          type="button"
          className="iconbtn webview__btn"
          title="Back"
          disabled={!canBack}
          onClick={() => ref.current?.goBack()}
        >
          <IconChevron size={15} className="webview__icon-back" />
        </button>
        <button
          type="button"
          className="iconbtn webview__btn"
          title="Forward"
          disabled={!canFwd}
          onClick={() => ref.current?.goForward()}
        >
          <IconChevron size={15} />
        </button>
        <button
          type="button"
          className="iconbtn webview__btn"
          title={loading ? 'Stop' : 'Reload'}
          onClick={() => {
            if (loading) ref.current?.stop();
            else void granted(() => ref.current?.reload());
          }}
        >
          {loading ? <IconClose size={15} /> : <IconRefreshCw size={15} />}
        </button>
        <input
          className="webview__address"
          aria-label="Address"
          value={address}
          spellCheck={false}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') navigate((e.target as HTMLInputElement).value);
          }}
          onFocus={(e) => e.target.select()}
        />
        {agentPage ? (
          // No way out to the system browser: it would open this computer's own localhost.
          describeAddress(normalizeUrl(address) ?? '').agents && (
            <MachineName name={agentPage.machine} />
          )
        ) : (
          <button
            type="button"
            className="iconbtn webview__btn"
            title="Open in system browser"
            onClick={() => openExternal(ref.current?.getURL() ?? src)}
          >
            <IconExternal size={15} />
          </button>
        )}
      </div>

      <div className="webview__body">
        {failure ? (
          <div className="webview__error">
            <p className="webview__error-title">This page didn’t load</p>
            <LoadFailure code={failure.code} desc={failure.desc} />
            <p className="webview__error-url">{failure.url}</p>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => navigate(failure.url)}
            >
              ↻ Retry
            </button>
          </div>
        ) : (
          <webview
            ref={frameRef as React.Ref<HTMLElement>}
            className="webview__frame"
            src={src}
            partition={agentPage?.partition ?? 'persist:webview'}
          />
        )}
      </div>
    </div>
  );
}
