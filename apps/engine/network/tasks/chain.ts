import { randomUUID } from 'node:crypto';
import { type SessionAddress, sessionAddress } from '@conduit/protocol/network/directory';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { TASK_CHAIN_MAX, type Task } from '@conduit/protocol/network/tasks';
export function same(a: SessionAddress, b: SessionAddress) {
  return a.machine === b.machine && a.session === b.session;
}
export function delegate(
  from: SessionAddress,
  to: SessionAddress,
  active: Task[],
  parent?: string,
): NetworkResult<Task> {
  const source = sessionAddress.safeParse(from),
    target = sessionAddress.safeParse(to);
  if (!source.success || !target.success) return { ok: false, error: 'invalid' };
  let chain = [source.data];
  if (parent !== 'none' && (active.length > 0 || parent !== undefined)) {
    const previous = active.find((t) => t.id === parent);
    if (!previous || !same(previous.chain[previous.chain.length - 1], from))
      return { ok: false, error: 'task_required' };
    chain = previous.chain;
  }
  if (chain.some((s) => same(s, to))) return { ok: false, error: 'would_loop' };
  if (chain.length >= TASK_CHAIN_MAX) return { ok: false, error: 'chain_too_long' };
  return { ok: true, value: { id: randomUUID(), chain: [...chain, target.data], state: 'active' } };
}
