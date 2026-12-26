import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import type { NetworkResult } from '@conduit/protocol/network/result';
import {
  SERVER_PROTOCOL_GENERATION,
  type ServerMethods,
} from '@conduit/workspace/contracts/server-protocol';
import { readServerSecret } from '@conduit/workspace/server-secret';
import { version } from '../../../package.json';
import { type Engine, signOutRemainder } from './status';

class RestartSent extends Error {}
function unwrap<T>(result: NetworkResult<T>) {
  if (!result.ok) throw Error(`Network request failed (${result.error}).`);
  return result.value;
}
export function createPipe(userData: string, endpoint: string) {
  async function request<
    K extends
      | 'hello'
      | 'network.join'
      | 'network.leave'
      | 'network.state'
      | 'network.acknowledgeRemovalWarning'
      | 'server.restart'
      | 'server.stopAll'
      | 'events.subscribe',
  >(
    method: K,
    params: ServerMethods[K]['params'],
    owner?: string,
  ): Promise<ServerMethods[K]['result']> {
    const auth = readServerSecret(userData);
    if (!auth) throw Error('Engine is offline.');
    const socket = connect(endpoint);
    socket.setTimeout(15000, () => socket.destroy(Error('Engine timed out.')));
    const reader = createInterface({ input: socket });
    const send = (id: number, method: string, params: unknown) =>
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    let sent = false;
    try {
      send(1, 'hello', { auth, appVersion: version, generation: SERVER_PROTOCOL_GENERATION });
      for await (const line of reader) {
        const answer = JSON.parse(line);
        if (answer.error) throw Error('Engine refused the request. Check the installed version.');
        if (answer.id === 1 && method !== 'hello') {
          if (
            (method === 'server.restart' ||
              method === 'server.stopAll' ||
              method === 'events.subscribe') &&
            answer.result.form !== 'lite'
          )
            throw Error('Cannot restart a Desktop engine.');
          if (
            owner &&
            (answer.result.form !== 'lite' || answer.result.supervisor?.terminal !== owner)
          )
            throw Error('Another supervisor took over.');
          send(2, method, params);
          sent = true;
        } else if (answer.id === (method === 'hello' ? 1 : 2)) return answer.result;
      }
      if (sent && method === 'server.restart') throw new RestartSent();
      throw Error('Engine disconnected.');
    } catch (error) {
      if (
        sent &&
        method === 'server.restart' &&
        (error as NodeJS.ErrnoException).code === 'ECONNRESET'
      )
        throw new RestartSent();
      throw error;
    } finally {
      reader.close();
      socket.destroy();
    }
  }
  const api: Engine = {
    state: async () => unwrap(await request('network.state', {})),
    join: async (origin) => unwrap(await request('network.join', { origin })),
    async leave() {
      const result = await request('network.leave', {});
      if (!result.ok && result.remaining?.length)
        throw Error(`Still signed in. ${signOutRemainder(result.remaining)}`);
      unwrap(result);
      return result.remaining;
    },
    acknowledgeRemovalWarning: async (id) =>
      unwrap(await request('network.acknowledgeRemovalWarning', { id })),
  };
  return {
    api,
    hello: () => request('hello', { appVersion: version, generation: SERVER_PROTOCOL_GENERATION }),
    hasAgents: async (owner: string) =>
      (await request('events.subscribe', {}, owner)).sessions.some(
        (s) => s.runtime.spawn !== 'none',
      ),
    leaveForUninstall: async (owner: string) =>
      unwrap(await request('network.leave', { waitForCloud: true }, owner)),
    stopAll: (owner: string) => request('server.stopAll', {}, owner),
    restart: async (owner?: string) => {
      try {
        return await request('server.restart', { reason: 'update' }, owner);
      } catch (error) {
        if (error instanceof RestartSent) return {};
        throw error;
      }
    },
  };
}
