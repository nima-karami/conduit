import { Transform } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { check, Failure, source } from './identity/sessions';
import { createShares, type Hold } from './shares';

const MiB = 1024 * 1024;
// A source is one address, or one IPv6 /64: a whole office can be behind it.
const limits = {
  running: 128,
  sourceRunning: 64,
  unfinished: 512,
  sourceUnfinished: 64,
  // A Library change is up to 112 MiB, so one source can send two of the largest at once.
  bytes: 512 * MiB,
  sourceBytes: 256 * MiB,
};
export type RequestLimits = typeof limits;

/**
 * A body that is still arriving holds only its source's allowance. The slot everyone shares is taken
 * once it is here, so a caller who never finishes can't keep others out.
 */
export function requestSlots(app: FastifyInstance, overrides: Partial<RequestLimits> = {}) {
  const max = { ...limits, ...overrides };
  const running = createShares(max.sourceRunning, max.running);
  const unfinished = createShares(max.sourceUnfinished, max.unfinished);
  const bytes = createShares(max.sourceBytes, max.bytes);
  const arriving = new WeakMap<FastifyRequest, Hold>();
  // A health check on the host comes without the proxy's header. The routes a proxy mistake would
  // matter to still report it.
  const from = (req: FastifyRequest) => source(req, false);
  app.addHook('onRequest', async (req, reply) => {
    if (!(req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0)) return;
    const slot = unfinished(from(req));
    check(slot, 'limit');
    arriving.set(req, slot);
    reply.raw.once('close', slot.release);
  });
  app.addHook('preParsing', async (req, reply, payload) => {
    if (!arriving.has(req)) return payload;
    const held = bytes(from(req), 0);
    check(held, 'limit');
    // Held until the response is gone, as the parsed body lives that long.
    reply.raw.once('close', held.release);
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        if (held.grow(chunk.length)) done(null, chunk);
        else done(new Failure('limit'));
      },
    });
    // Fastify stops listening once it has answered, while the rest of a body can still arrive.
    counted.on('error', () => payload.unpipe(counted));
    payload.on('error', (error) => counted.destroy(error));
    return payload.pipe(counted);
  });
  app.addHook('preValidation', async (req, reply) => {
    arriving.get(req)?.release();
    // A caller who has already left would never give the slot back.
    check(!reply.raw.destroyed, 'limit');
    const slot = running(from(req));
    check(slot, 'limit');
    reply.raw.once('close', slot.release);
  });
}
