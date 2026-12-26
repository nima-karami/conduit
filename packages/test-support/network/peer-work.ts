import { channel } from 'node:diagnostics_channel';
import { setImmediate as nextTurn, setTimeout as pause } from 'node:timers/promises';
import { MqttClient } from 'mqtt';

const cryptoMethods = [
  'decrypt',
  'deriveBits',
  'deriveKey',
  'digest',
  'encrypt',
  'exportKey',
  'generateKey',
  'importKey',
  'sign',
  'unwrapKey',
  'verify',
  'wrapKey',
] as const;

/** Real work can span several turns even though one fake timer has already fired. */
export function observePeerWork(origin: string, held: (client: string) => boolean) {
  const pending = new Map<object, string>();
  const forwarded = new Map<string, Map<string, object[]>>();
  const { subtle } = crypto;
  const restoreCrypto = cryptoMethods.map((method) => {
    const descriptor = Object.getOwnPropertyDescriptor(subtle, method);
    const original = subtle[method];
    Object.defineProperty(subtle, method, {
      configurable: true,
      value: async (...args: unknown[]) => {
        const job = {};
        pending.set(job, `Web Crypto ${method}`);
        try {
          return await Reflect.apply(original, subtle, args);
        } finally {
          pending.delete(job);
        }
      },
    });
    return () => {
      if (descriptor) Object.defineProperty(subtle, method, descriptor);
      else Reflect.deleteProperty(subtle, method);
    };
  });
  const requestStart = channel('undici:request:create');
  const responseEnd = channel('undici:request:trailers');
  const requestError = channel('undici:request:error');
  type Request = { origin: string; method: string; path: string };
  function start(value: unknown) {
    const { request } = value as { request: Request };
    if (request.origin === origin) pending.set(request, `${request.method} ${request.path}`);
  }
  function end(value: unknown) {
    const { request } = value as { request: Request };
    pending.delete(request);
  }
  requestStart.subscribe(start);
  responseEnd.subscribe(end);
  requestError.subscribe(end);
  const connect = MqttClient.prototype.connect;
  const clients = new WeakSet<MqttClient>();
  MqttClient.prototype.connect = function <T extends MqttClient>(this: T): T {
    if (!clients.has(this)) {
      clients.add(this);
      const inFlight = new Map<string, object>();
      const startPacket = (key: string, label: string) => {
        finishPacket(key);
        const request = {};
        inFlight.set(key, request);
        pending.set(request, label);
      };
      const finishPacket = (key: string) => {
        const request = inFlight.get(key);
        if (request) pending.delete(request);
        inFlight.delete(key);
      };
      this.on('packetsend', (packet) => {
        if (packet.cmd === 'pingreq') startPacket('ping', 'MQTT ping');
        if (packet.cmd === 'connect') startPacket('connect', 'MQTT connect');
        if (packet.cmd === 'subscribe') startPacket(`sub:${packet.messageId}`, 'MQTT subscribe');
        if (packet.cmd === 'puback') finishPacket(`receive:${packet.messageId}`);
        if (packet.cmd === 'publish' && packet.qos === 1 && !held(this.options.clientId ?? ''))
          startPacket(`pub:${packet.messageId}`, `MQTT publish ${packet.topic}`);
      });
      this.on('packetreceive', (packet) => {
        if (packet.cmd === 'pingresp') finishPacket('ping');
        if (packet.cmd === 'connack') finishPacket('connect');
        if (packet.cmd === 'suback') finishPacket(`sub:${packet.messageId}`);
        if (packet.cmd === 'puback') finishPacket(`pub:${packet.messageId}`);
        if (packet.cmd === 'publish') {
          const queue = forwarded.get(this.options.clientId ?? '')?.get(packet.topic);
          const delivered = queue?.shift();
          if (delivered) pending.delete(delivered);
          if (packet.qos === 1)
            startPacket(`receive:${packet.messageId}`, `MQTT receive ${packet.topic}`);
        }
      });
      this.on('close', () => {
        for (const key of inFlight.keys()) finishPacket(key);
      });
    }
    connect.call(this);
    return this;
  };

  return {
    start(label: string) {
      const item = {};
      pending.set(item, label);
      return () => pending.delete(item);
    },
    forwarding(client: string, topic: string) {
      const topics = forwarded.get(client) ?? new Map<string, object[]>();
      const queue = topics.get(topic) ?? [];
      const item = {};
      queue.push(item);
      topics.set(topic, queue);
      forwarded.set(client, topics);
      pending.set(item, `MQTT forward ${topic}`);
    },
    disconnected(client: string) {
      for (const queue of forwarded.get(client)?.values() ?? [])
        for (const item of queue) pending.delete(item);
      forwarded.delete(client);
    },
    async wait() {
      const deadline = performance.now() + 4000;
      // First let ready sockets and promise continuations register their work.
      for (;;) {
        await nextTurn();
        if (!pending.size) {
          await nextTurn();
          if (!pending.size) return;
        }
        if (performance.now() >= deadline) {
          throw new Error(`Test peer work did not settle: ${[...pending.values()].join(', ')}`);
        }
        await pause(1);
      }
    },
    close() {
      MqttClient.prototype.connect = connect;
      for (const restore of restoreCrypto) restore();
      requestStart.unsubscribe(start);
      responseEnd.unsubscribe(end);
      requestError.unsubscribe(end);
    },
  };
}
