import * as z from 'zod';

const requestId = z.string().min(1).max(128);
const outgoing = z.object({
  post: z.object({ type: z.literal('html:canPreview'), requestId }),
});
const incoming = z.object({
  message: z.object({ type: z.literal('html:canPreviewResult'), requestId, result: z.unknown() }),
});
const accepted = z.object({ ok: z.literal(true), url: z.string().max(32768) });
const declined = z.object({
  ok: z.literal(false),
  reason: z.enum(['blocked', 'too-large', 'missing', 'unsupported', 'unreadable']),
  detail: z.string().max(2000).optional(),
});

function decode(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** Pair preview claims to a specific authenticated workbench channel. */
export function trackRemotePreviewRequests() {
  const pending = new Map<string, number>();
  return {
    sent(body: string) {
      if (body.length > 65536 || !body.includes('"html:canPreview"')) return;
      const now = performance.now();
      for (const [id, deadline] of pending) {
        if (deadline <= now) pending.delete(id);
      }
      if (pending.size >= 32) return;
      const parsed = outgoing.safeParse(decode(body));
      if (parsed.success) pending.set(parsed.data.post.requestId, now + 15_000);
    },
    reply(body: string, offer: (url: string) => string | null) {
      if (!body.includes('"html:canPreviewResult"')) return body;
      const parsed = incoming.safeParse(decode(body));
      if (!parsed.success) return body;
      const { message } = parsed.data;
      const deadline = pending.get(message.requestId);
      pending.delete(message.requestId);
      const asked = deadline !== undefined && deadline > performance.now();
      const answer = accepted.safeParse(message.result);
      const refusal = declined.safeParse(message.result);
      const url = asked && answer.success ? offer(answer.data.url) : null;
      const result = url
        ? { ok: true, url }
        : asked && refusal.success
          ? refusal.data
          : { ok: false, reason: 'unreadable' };
      return JSON.stringify({ message: { ...message, result } });
    },
  };
}
