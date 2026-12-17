import type { HostToWebview, WebviewToHost } from '../../src/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '../../src/settings';
import { baseHandlers, messagesWithoutReplies } from './base-handlers';

export type HostBridge = NonNullable<Window['agentDeck']>;
export type StoryEmit = (msg: HostToWebview) => void;
export type StoryHandlers = {
  [K in WebviewToHost['type']]?: (
    msg: Extract<WebviewToHost, { type: K }>,
    emit: StoryEmit,
  ) => void;
};
type BootBridgeKey = 'win' | 'windowsPty' | 'initialSettings';
export interface StoryHostSpec {
  messages?: readonly HostToWebview[];
  on?: StoryHandlers;
  bridge?: Partial<Omit<HostBridge, BootBridgeKey>> & Partial<Record<BootBridgeKey, never>>;
}
export interface HostFault {
  kind: 'message' | 'bridge';
  name: string;
}

const optionalBridge = new Set(['trayAvailable', 'windowsPty', 'library', 'mcpSetup']);
const listeners = new Set<StoryEmit>();
const faultListeners = new Set<() => void>();
let spec: StoryHostSpec = {};
let faults: readonly HostFault[] = [];
let settings = DEFAULT_SETTINGS;

const emit: StoryEmit = (message) => {
  for (const listener of listeners) listener(message);
};

export function storySettings(): AppSettings {
  return settings;
}

export function setStoryHost(next: StoryHostSpec): void {
  spec = next;
}

export function emitStoryMessages(): void {
  for (const message of spec.messages ?? []) emit(message);
}

export function hostFaults(): readonly HostFault[] {
  return faults;
}

export function onHostFault(listener: () => void) {
  faultListeners.add(listener);
  return () => {
    faultListeners.delete(listener);
  };
}

function recordFault(kind: HostFault['kind'], name: string): string {
  faults = [...faults, { kind, name }];
  const text = `[story host] unhandled ${kind}: ${name}`;
  console.error(text);
  for (const listener of faultListeners) listener();
  return text;
}

const requiredReplies: Partial<Record<WebviewToHost['type'], HostToWebview['type']>> = {
  ready: 'state',
  readDir: 'dirEntries',
  getReleaseNotes: 'releaseNotes',
  'network:get': 'network:state',
  'review:loadNotes': 'review:notes',
  requestProject: 'repoDelta',
  visible: 'repoDelta',
  'changes:subscribe': 'repoDelta',
  indexProject: 'projectFiles',
  'term:start': 'term:data',
};

function matchesReply(message: WebviewToHost, reply: HostToWebview) {
  const expected = requiredReplies[message.type];
  if (expected && reply.type !== expected) return false;
  if ('requestId' in message && message.requestId !== undefined) {
    return 'requestId' in reply && message.requestId === reply.requestId;
  }
  if (message.type === 'readDir' && reply.type === 'dirEntries') return message.path === reply.path;
  if (
    message.type === 'requestProject' &&
    reply.type === 'repoDelta' &&
    message.sessionId !== undefined
  ) {
    return message.sessionId === reply.sessionId;
  }
  return true;
}

function requiresReply(message: WebviewToHost) {
  if (message.type === 'visible') return message.ids.length > 0;
  if (message.type === 'changes:subscribe') return message.sessionIds.length > 0;
  return !messagesWithoutReplies.has(message.type);
}

function post(message: WebviewToHost) {
  // The discriminant selects a handler for exactly this member of the union.
  const handler = (spec.on?.[message.type] ?? baseHandlers[message.type]) as
    | ((message: WebviewToHost, emit: StoryEmit) => void)
    | undefined;
  if (!handler) {
    recordFault('message', message.type);
    return;
  }
  if (message.type === 'updateSettings') settings = message.settings;
  // IPC replies arrive after the current renderer turn, including effects that subscribe after posting.
  queueMicrotask(() => {
    let replied = false;
    handler(message, (response) => {
      replied ||= matchesReply(message, response);
      emit(response);
    });
    if (!replied && requiresReply(message)) {
      recordFault('message', `${message.type} (no reply)`);
    }
  });
}

function installStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(String(key)) ?? null,
    setItem: (key, value) => {
      values.set(String(key), String(value));
    },
    removeItem: (key) => {
      values.delete(String(key));
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
}

function installDeterminism() {
  const stamp = Date.parse('2026-01-15T10:00:00Z');
  const NativeDate = Date;
  window.Date = new Proxy(NativeDate, {
    apply: () => new NativeDate(stamp).toString(),
    construct: (target, args: unknown[], newTarget) =>
      Reflect.construct(target, args.length ? args : [stamp], newTarget),
    get(target, name, receiver) {
      return name === 'now' ? () => stamp : Reflect.get(target, name, receiver);
    },
  });

  let seed = 19;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  Math.random = random;
  crypto.randomUUID = () => {
    const hex = (n: number) =>
      Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join('');
    return `${hex(8)}-${hex(4)}-4${hex(3)}-${(8 + Math.floor(random() * 4)).toString(16)}${hex(3)}-${hex(12)}`;
  };
}

function missing(name: string) {
  return () => Promise.reject(new Error(recordFault('bridge', name)));
}

function missingGroup(name: string) {
  return new Proxy(
    {},
    {
      get(_target, method) {
        if (typeof method === 'string') return missing(`${name}.${method}`);
      },
    },
  );
}

export function installStoryHost(initialSettings: AppSettings): void {
  settings = initialSettings;
  installStorage();
  installDeterminism();
  const base: Partial<HostBridge> = {
    initialSettings,
    post,
    async lsp(message) {
      switch (message.type) {
        case 'lsp:statusSnapshot':
          return { servers: [], languages: [] };
        case 'lsp:trustState':
          return { trusted: [], prompt: null };
        case 'lsp:visible':
          return { ok: true };
        default:
          return missing(message.type)();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    win: {
      minimize: () => {
        recordFault('bridge', 'win.minimize');
      },
      toggleMaximize: () => {
        recordFault('bridge', 'win.toggleMaximize');
      },
      close: () => {
        recordFault('bridge', 'win.close');
      },
      new: () => {
        recordFault('bridge', 'win.new');
      },
      isMaximized: async () => false,
      onMaximizeChange: () => () => {},
    },
  };
  // Every missing required member is surfaced by the proxy's get trap.
  window.agentDeck = new Proxy(base as HostBridge, {
    get(target, key) {
      if (typeof key !== 'string') return Reflect.get(target, key);
      const field = key as keyof HostBridge;
      const overridden = spec.bridge?.[field];
      if (overridden !== undefined) return overridden;
      const present = target[field];
      if (present !== undefined || optionalBridge.has(key)) return present;
      if (key === 'skills' || key === 'mcpInstall') return missingGroup(key);
      return missing(key);
    },
  });
}
