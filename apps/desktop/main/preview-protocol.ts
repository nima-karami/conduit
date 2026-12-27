/**
 * Desktop's side of the `conduit-preview:` scheme (ADR 0005): the per-session handler and the request filter. The engine
 * decides which file each address may have, on every load: see apps/engine/workbench/preview/confine.ts.
 */

import { Readable } from 'node:stream';
import type { ServerMethods } from '@conduit/workspace/contracts/server-protocol';
import { openResolved } from '@conduit/workspace/open-regular';
import {
  buildPreviewUrl,
  isPreviewUrl,
  MAX_PREVIEW_BYTES,
  PREVIEW_SCHEME,
  type PreviewReason,
  parsePreviewUrl,
  previewContentType,
} from '@conduit/workspace/preview-url';
import { protocol, type Session, webContents } from 'electron';
import {
  type createRemotePreviewAliases,
  isRemotePreviewToken,
  parseRemotePreviewRequest,
  previewRequestDecision,
  type RemotePreviewLease,
  resolveRemotePreviewNetwork,
} from './workbench/remote-preview-access';

export const PREVIEW_PARTITION = 'conduit-preview';
const MISSING_REMOTE_TOKEN = 'remotemissing';

/**
 * Must be called at module scope, before app ready, or Electron throws.
 *
 * No `stream: true`: `protocol.handle` returns a `Response`, whose body already streams —
 * the flag belongs to the deprecated `registerStreamProtocol` path and implying otherwise
 * sends the next reader looking for a handler that does not exist.
 */
export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PREVIEW_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false },
    },
  ]);
}

const REASON_TEXT: Record<PreviewReason, string> = {
  blocked: 'This file is outside the workspace folder it was requested from.',
  'too-large': 'This file is larger than the 8 MB preview limit.',
  missing: 'This file no longer exists.',
  unsupported: 'This is not a valid preview address.',
  unreadable: 'This file could not be read.',
};

/**
 * A `<webview>` surfaces no HTTP status, so a bare error body renders as a blank pane with
 * nothing to read. `protocol.handle` exposes no main-frame flag, so the stand-in is the
 * requested type: `text/html` — every main-frame load this feature produces, since a guest's
 * src is always a .html/.htm file — gets a recognisable error document, while a subresource
 * keeps the bare status, where a body would only be mis-parsed as CSS/JS.
 */
function failure(reason: PreviewReason, status: 404 | 413 | 500, contentType = ''): Response {
  if (contentType !== 'text/html') return new Response(null, { status });
  const body =
    `<!doctype html><meta charset="utf-8"><title>Preview unavailable</title>` +
    `<body data-conduit-preview-error="${reason}" style="font:14px/1.6 system-ui,sans-serif;margin:0;padding:28px;background:#14161a;color:#8a90a0">` +
    `<strong style="display:block;font-size:15px;color:#cdd3df;margin-bottom:6px">Preview unavailable</strong>${REASON_TEXT[reason]}</body>`;
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

/**
 * The file as a streamed body. Opened before the Response exists so an unreadable file still
 * fails the request, and the handle closes with the stream (end, error or cancel).
 *
 * Null when it is no longer at the location the engine confirmed. See ADR 0005 §3.
 */
export async function previewFileResponse(
  file: string,
  contentType: string,
): Promise<Response | null> {
  const handle = await openResolved(file);
  if (!handle) return null;
  try {
    const { size } = await handle.stat();
    if (size > MAX_PREVIEW_BYTES) {
      await handle.close();
      return failure('too-large', 413, contentType);
    }
    // An empty file has no last byte to stop at.
    if (size === 0) await handle.close();
    const body =
      size > 0
        ? (Readable.toWeb(handle.createReadStream({ end: size - 1 })) as ReadableStream<Uint8Array>)
        : null;
    return new Response(body, {
      headers: {
        'content-type': contentType,
        'content-length': String(size),
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    await handle.close();
    throw err;
  }
}

type PreviewAddress = ServerMethods['workbench.preview']['params'];
type AskPreview = (
  address: PreviewAddress,
) => Promise<ServerMethods['workbench.preview']['result']>;

/** Who saves a file often replaces it, so the one that was checked can be gone again. */
const TRIES = 3;

export async function servePreview(
  ask: AskPreview,
  address: PreviewAddress,
  leafType: string,
): Promise<Response> {
  for (let left = TRIES; left > 0; left--) {
    const verdict = await ask(address);
    if (!verdict.ok) return failure(verdict.reason, verdict.status, leafType);
    try {
      const response = await previewFileResponse(verdict.path, verdict.contentType);
      if (response) return response;
    } catch {
      return failure('unreadable', 500, verdict.contentType);
    }
  }
  return failure('unreadable', 500, leafType);
}

export function registerPreviewProtocol(
  ses: Session,
  /** The engine's answer. It must not reject: a blank pane says nothing. */
  ask: AskPreview,
  isNetworkAllowed: (guestId: number | undefined) => boolean,
  onBlocked: (guestId: number | undefined, host: string) => void,
  remote?: {
    aliases: ReturnType<typeof createRemotePreviewAliases>;
    load(lease: RemotePreviewLease, segments: string[], request: Request): Promise<Response>;
  },
): void {
  ses.protocol.handle(PREVIEW_SCHEME, async (request) => {
    const parsed = parsePreviewUrl(request.url);
    if (!parsed) return failure('unsupported', 404);
    const leafType = previewContentType(parsed.segments[parsed.segments.length - 1]);
    if (remote && isRemotePreviewToken(parsed.token)) {
      const address = parseRemotePreviewRequest(request.url, request.method);
      const lease = address && remote.aliases.bound(address.token);
      const response =
        address && lease
          ? await remote.load(lease, address.segments, request)
          : new Response(null, { status: 404 });
      if (response.ok) return response;
      const reason =
        response.status === 413 ? 'too-large' : response.status === 404 ? 'missing' : 'unreadable';
      const status = reason === 'too-large' ? 413 : reason === 'missing' ? 404 : 500;
      const reply =
        request.method === 'HEAD'
          ? new Response(null, { status })
          : failure(reason, status, leafType);
      reply.headers.set('cache-control', 'no-store');
      return reply;
    }

    return servePreview(ask, parsed, leafType);
  });

  // No-filter overload: `WebRequestFilter.urls` is required in the form that takes one.
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (remote) {
      const address = parsePreviewUrl(details.url);
      if (address?.token === MISSING_REMOTE_TOKEN) {
        callback({ cancel: false });
        return;
      }
      const guest = details.webContentsId;
      const requester = guest === undefined ? undefined : webContents.fromId(guest);
      const decision = previewRequestDecision(
        remote.aliases,
        {
          url: details.url,
          method: details.method,
          window: requester?.hostWebContents?.id,
          guest,
        },
        isNetworkAllowed(guest),
      );
      if (decision === 'missing' && address) {
        callback({ redirectURL: buildPreviewUrl(MISSING_REMOTE_TOKEN, address.segments) });
        return;
      }
      if (decision === 'allow') {
        if (!address && guest !== undefined && remote.aliases.isRemoteGuest(guest)) {
          void resolveRemotePreviewNetwork(details.url, async (host) => {
            const resolved = await ses.resolveHost(host);
            return resolved.endpoints.map((endpoint) => endpoint.address);
          }).then((allowed) => {
            callback({ cancel: !allowed });
            if (!allowed) onBlocked(guest, new URL(details.url).hostname);
          });
        } else {
          callback({ cancel: false });
        }
        return;
      }
    } else if (isPreviewUrl(details.url) || isNetworkAllowed(details.webContentsId)) {
      callback({ cancel: false });
      return;
    }
    callback({ cancel: true });
    onBlocked(details.webContentsId, new URL(details.url).hostname);
  });
}
