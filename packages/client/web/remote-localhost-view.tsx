import { qualify } from '@conduit/workspace/contracts/machine-id';
import { displayTitleForUrl } from '@conduit/workspace/web-url';
import { useEffect, useRef, useState } from 'react';
import { mountBrowserPreview } from '../bridge';
import { localhostAddress, type WebTarget } from './web-target';

function Frame({
  target,
  onFail,
  onTitle,
}: {
  target: Extract<WebTarget, { kind: 'localhost' }>;
  onFail: () => void;
  onTitle?: (title: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const titleRef = useRef(onTitle);
  titleRef.current = onTitle;
  const { machine, session, url } = target;
  useEffect(() => {
    // One element per mount: a late dispose must not blank the frame that replaced it.
    const frame = document.createElement('iframe');
    frame.className = 'webview__frame';
    frame.title = localhostAddress(url);
    box.current?.append(frame);
    const at = new URL(url);
    let gone = false;
    let dispose: (() => void) | undefined;
    const fail = () => {
      if (!gone) failRef.current();
    };
    // Async, so that a shell with no previews rejects instead of throwing out of the effect.
    const mount = async () =>
      mountBrowserPreview(
        frame,
        { kind: 'localhost', session: qualify(machine, session), port: Number(at.port || 80) },
        at.pathname + at.search + at.hash,
        // Also called for a slow page, which keeps its frame.
        () => {
          if (!frame.hasAttribute('src')) fail();
        },
        (title) => {
          if (!gone) titleRef.current?.(title || displayTitleForUrl(url));
        },
      );
    void mount().then((done) => {
      if (gone) done();
      else dispose = done;
    }, fail);
    return () => {
      gone = true;
      dispose?.();
      frame.remove();
    };
  }, [machine, session, url]);
  return <div className="webview__host" ref={box} />;
}

/** The browser's view of an agent's page: a frame over the preview worker. */
export function RemoteLocalhostView({
  target,
  onTitle,
}: {
  target: Extract<WebTarget, { kind: 'localhost' }>;
  onTitle?: (title: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  if (!failed) return <Frame target={target} onFail={() => setFailed(true)} onTitle={onTitle} />;
  return (
    <div className="webview__error">
      <p className="webview__error-title">This page didn’t load</p>
      <button type="button" className="btn btn--primary" onClick={() => setFailed(false)}>
        Try again
      </button>
    </div>
  );
}
