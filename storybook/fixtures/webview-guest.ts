import type { WebviewTag } from 'electron';

type GuestMethods = Pick<
  WebviewTag,
  | 'getURL'
  | 'getTitle'
  | 'getWebContentsId'
  | 'canGoBack'
  | 'canGoForward'
  | 'goBack'
  | 'goForward'
  | 'reload'
  | 'stop'
  | 'copy'
  | 'selectAll'
  | 'executeJavaScript'
  | 'findInPage'
  | 'stopFindInPage'
>;

type GuestPage =
  | { state: 'loaded'; html: string; title: string }
  | { state: 'loading' }
  | { state: 'failed'; errorCode: number; errorDescription: string };

function fire(element: HTMLElement, kind: string, detail?: object) {
  element.dispatchEvent(Object.assign(new Event(kind), detail));
}

function mountGuest(element: HTMLElement, guestId: number, pageFor: (url: string) => GuestPage) {
  let guestFrame: HTMLIFrameElement | null = null;
  let generation = 0;
  let findId = 0;
  const history: string[] = [];
  let cursor = -1;
  const url = () => history[cursor] ?? '';
  const select = () => guestFrame?.contentDocument?.getSelection();
  const frameDocument = () => guestFrame?.contentDocument;

  function navigate() {
    const request = ++generation;
    guestFrame?.remove();
    guestFrame = null;
    const page = pageFor(url());
    fire(element, 'did-start-loading');
    if (page.state === 'loading') return;
    if (page.state === 'failed') {
      fire(element, 'did-fail-load', {
        errorCode: page.errorCode,
        errorDescription: page.errorDescription,
        validatedURL: url(),
        isMainFrame: true,
      });
      fire(element, 'did-stop-loading');
      return;
    }

    const frame = element.ownerDocument.createElement('iframe');
    frame.title = page.title;
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.style.cssText = 'width: 100%; height: 100%; border: 0; display: block';
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${page.html}`;
    frame.addEventListener(
      'load',
      () => {
        if (request !== generation || !element.isConnected) return;
        fire(element, 'did-navigate', { url: url() });
        fire(element, 'dom-ready');
        fire(element, 'page-title-updated', { title: page.title });
        fire(element, 'did-finish-load');
        fire(element, 'did-stop-loading');
      },
      { once: true },
    );
    guestFrame = frame;
    element.append(frame);
  }

  const methods: GuestMethods = {
    getURL: url,
    getTitle: () => guestFrame?.title ?? '',
    getWebContentsId: () => guestId,
    canGoBack: () => cursor > 0,
    canGoForward: () => cursor + 1 < history.length,
    goBack: () => {
      if (cursor > 0) {
        cursor--;
        navigate();
      }
    },
    goForward: () => {
      if (cursor + 1 < history.length) {
        cursor++;
        navigate();
      }
    },
    reload: navigate,
    stop: () => {
      generation++;
      fire(element, 'did-stop-loading');
    },
    copy: () => {
      void navigator.clipboard?.writeText(select()?.toString() ?? '');
    },
    selectAll: () => {
      const body = frameDocument()?.body;
      if (body) select()?.selectAllChildren(body);
    },
    executeJavaScript: async (code: string) => {
      if (code === 'window.scrollY') return guestFrame?.contentWindow?.scrollY ?? 0;
      const match = /^window\.scrollTo\(0, (\d+(?:\.\d+)?)\)$/.exec(code);
      if (match) guestFrame?.contentWindow?.scrollTo(0, Number(match[1]));
    },
    findInPage: (text, options) => {
      const requestId = ++findId;
      const body = frameDocument()?.body.textContent ?? '';
      const matches = text ? body.toLowerCase().split(text.toLowerCase()).length - 1 : 0;
      if (!options?.findNext || matches === 0) ordinal = matches ? 1 : 0;
      else
        ordinal = ((ordinal + (options.forward === false ? matches - 2 : matches)) % matches) + 1;
      queueMicrotask(() =>
        fire(element, 'found-in-page', {
          result: { requestId, matches, activeMatchOrdinal: ordinal },
        }),
      );
      return requestId;
    },
    stopFindInPage: () => {
      ordinal = 0;
      select()?.removeAllRanges();
    },
  };
  let ordinal = 0;
  Object.assign(element, methods);

  function syncSource() {
    const next = element.getAttribute('src') ?? '';
    if (!next || next === url()) return;
    history.splice(++cursor, Infinity, next);
    navigate();
  }
  fire(element, 'did-attach');
  syncSource();
  return {
    syncSource,
    dispose() {
      generation++;
      guestFrame?.remove();
      for (const key of Object.keys(methods)) Reflect.deleteProperty(element, key);
    },
  };
}

export function observeStoryGuests(
  root: HTMLElement,
  pageFor: (url: string) => GuestPage,
): () => void {
  let guestId = 0;
  const guests = new Map<HTMLElement, ReturnType<typeof mountGuest>>();
  function sync() {
    for (const [element, guest] of guests) {
      if (!root.contains(element)) {
        guest.dispose();
        guests.delete(element);
      }
    }
    for (const element of root.querySelectorAll<HTMLElement>('webview')) {
      const current = guests.get(element);
      if (current) current.syncSource();
      else guests.set(element, mountGuest(element, ++guestId, pageFor));
    }
  }

  // Chromium cannot register Electron's hyphenless tag, so only guests in the opted-in story are enhanced.
  let frame: number | null = null;
  function schedule() {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      sync();
    });
  }
  const observer = new MutationObserver(schedule);
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src'],
  });
  schedule();
  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    for (const guest of guests.values()) guest.dispose();
    guests.clear();
  };
}
