import type { ImgHTMLAttributes } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { post, subscribe } from '../bridge';
import { Waiting } from '../loading/loading';
import { remoteImageHost, resolveMdImage } from './md-links';

// Monotonic id so each in-flight md:image request matches only its own reply (multiple
// images per doc; a doc switch supersedes older requests).
let mdImageReqSeq = 0;

/**
 * Renders a markdown `<img>`. A `data:` source renders as-is; a relative/absolute LOCAL
 * source is resolved against the doc dir (webview/md-links.ts resolveMdImage) and its bytes
 * fetched through the host as a data URL — the webview is served from `file://` at the dist
 * dir, so an unresolved relative src 404s (the north-star bug). A REMOTE `http(s)` source is
 * NOT auto-loaded: it renders a compact click-to-load placeholder so agent/repo-authored
 * markdown can't silently phone home via a tracking pixel; the click swaps in the real
 * `<img>` (reset on doc switch / unmount). Shows a placeholder while a local image loads and
 * the alt text if the fetch fails.
 */
export function MarkdownImage({
  src,
  alt,
  title,
  docPath,
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & { docPath: string }) {
  const resolved = useMemo(
    () => resolveMdImage(typeof src === 'string' ? src : '', docPath),
    [src, docPath],
  );
  const isRemoteHttp = resolved.kind === 'remote' && /^https?:\/\//i.test(resolved.src ?? '');
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'ok'; dataUrl: string } | { status: 'error' }
  >(resolved.kind === 'local' ? { status: 'loading' } : { status: 'ok', dataUrl: '' });
  const [remoteLoaded, setRemoteLoaded] = useState(false);

  useEffect(() => {
    setRemoteLoaded(false); // a new src / doc switch re-arms the remote click-to-load gate
    if (resolved.kind !== 'local' || !resolved.resolvedPath) return;
    setState({ status: 'loading' });
    const requestId = ++mdImageReqSeq;
    let done = false;
    const unsub = subscribe((msg) => {
      if (msg.type !== 'md:imageResult' || msg.requestId !== requestId) return;
      done = true;
      if (msg.dataUrl) setState({ status: 'ok', dataUrl: msg.dataUrl });
      else setState({ status: 'error' });
      unsub();
    });
    post({ type: 'md:image', requestId, path: resolved.resolvedPath });
    return () => {
      if (!done) unsub();
    };
  }, [resolved]);

  if (isRemoteHttp && !remoteLoaded) {
    const host = remoteImageHost(resolved.src);
    return (
      <button
        type="button"
        className="markdown-img-status markdown-img-load"
        title={title}
        onClick={() => setRemoteLoaded(true)}
        aria-label={alt ? `Load image from ${host}: ${alt}` : `Load image from ${host}`}
      >
        Load image from {host}
        {alt ? ` — ${alt}` : ''}
      </button>
    );
  }

  if (resolved.kind !== 'local') {
    return <img {...rest} src={resolved.src ?? ''} alt={alt ?? ''} title={title} />;
  }
  if (state.status === 'loading') {
    return (
      <span className="markdown-img-wait">
        <Waiting kind="picture" label={alt || 'Loading image'} room={135} inline />
      </span>
    );
  }
  if (state.status === 'error') {
    return (
      <span className="markdown-img-status markdown-img-status--broken" role="img" aria-label={alt}>
        {alt ? `Image not found: ${alt}` : 'Image not found'}
      </span>
    );
  }
  return <img {...rest} src={state.dataUrl} alt={alt ?? ''} title={title} />;
}
