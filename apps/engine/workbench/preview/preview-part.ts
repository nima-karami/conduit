import path from 'node:path';
import { buildPreviewUrl, isPreviewUrl, PREVIEW_SCHEME } from '@conduit/workspace/preview-url';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import { RpcFault } from '../../transport/pipe';
import { type ClientPart, parsed, typeOf } from '../part';
import type { Reach } from '../reach';
import { type PreviewTokens, previewRealPath, previewStat, previewTargetForPath } from './confine';

type Answer = Extract<HostToWebview, { type: 'html:canPreviewResult' }>['result'];
const question = z.strictObject({
  type: z.literal('html:canPreview'),
  requestId: z.string(),
  path: z.string().min(1),
});

/** Where a client may load a page from. The page itself comes over its own way: see channel.ts and preview-protocol.ts. */
export function createPreviewPart(d: {
  tokens: PreviewTokens;
  roots(): string[];
  emit(message: HostToWebview): void;
}): ClientPart {
  async function addressOf(file: string, reach: Reach): Promise<Answer> {
    if (!(await reach.opens(file))) return { ok: false, reason: 'blocked' };
    const target = await previewTargetForPath(
      d.tokens,
      file,
      d.roots(),
      previewStat,
      previewRealPath,
    );
    if (!target.ok) return { ok: false, reason: target.reason, detail: target.detail };
    const below = path.relative(target.real, target.path).split(path.sep);
    const url = buildPreviewUrl(target.token, below);
    // A name the parser refuses (`:` is legal off Windows) would only be blocked by the guard.
    return isPreviewUrl(url) ? { ok: true, url } : { ok: false, reason: 'unsupported' };
  }
  return {
    post(message, reach) {
      if (typeOf(message) !== 'html:canPreview') return null;
      const { requestId, path: file } = parsed(question, message);
      return addressOf(file, reach).then((result) =>
        d.emit({ type: 'html:canPreviewResult', requestId, result }),
      );
    },
    call(name, args) {
      if (name !== 'previewOrigin') return null;
      const [root] = parsed(z.tuple([z.string().min(1)]), args);
      if (!d.roots().includes(root)) throw new RpcFault('not_found', 'That folder is not open');
      return d.tokens.grant(root).then((granted) => {
        if (!granted) throw new RpcFault('not_found', 'That folder is not there');
        return { origin: `${PREVIEW_SCHEME}://${granted.token}`, token: granted.token };
      });
    },
    close() {},
  };
}
