import type { HostToWebview, WebviewToHost } from '../../../packages/workspace/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '../../../packages/workspace/settings';
import { type StateMessage, stateMessage } from '../fixtures/base';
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

const optionalBridge = new Set<string>([
  'trayAvailable',
  'windowsPty',
  'library',
  'libraryMachine',
  'libraryCopy',
  'linksReplaced',
  'mcpSetup',
  'network',
  'machine',
  'folders',
  'upload',
  'readTree',
  'previewOrigin',
  'pasteFiles',
] satisfies (keyof HostBridge)[]);
const listeners = new Set<StoryEmit>();
const faultListeners = new Set<() => void>();
let spec: StoryHostSpec = {};
let faults: readonly HostFault[] = [];
let settings = DEFAULT_SETTINGS;
let lastState: StateMessage | undefined;

const emit: StoryEmit = (message) => {
  if (message.type === 'state') lastState = message;
  for (const listener of listeners) listener(message);
};

export function storySettings(): AppSettings {
  return settings;
}

export function settingsState(): StateMessage {
  return {
    ...(lastState ?? stateMessage({ agents: [], sessions: [], projects: [], repos: [] })),
    settings,
  };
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
  updateSettings: 'state',
  readDir: 'dirEntries',
  searchFiles: 'searchResults',
  'git:headBlob': 'git:headBlobResult',
  getReleaseNotes: 'releaseNotes',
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

function replyCheck(message: WebviewToHost) {
  if (message.type === 'visible' || message.type === 'changes:subscribe') {
    const pending = new Set(message.type === 'visible' ? message.ids : message.sessionIds);
    return {
      receive(reply: HostToWebview) {
        if (reply.type === 'repoDelta') pending.delete(reply.sessionId);
      },
      complete: () => pending.size === 0,
    };
  }
  let replied = messagesWithoutReplies.has(message.type);
  return {
    receive(reply: HostToWebview) {
      replied ||= matchesReply(message, reply);
    },
    complete: () => replied,
  };
}

function post(message: WebviewToHost) {
  const override = spec.on?.[message.type];
  // The discriminant selects a handler for exactly this member of the union.
  const handler = (override ?? baseHandlers[message.type]) as
    | ((message: WebviewToHost, emit: StoryEmit) => void)
    | undefined;
  if (!handler) {
    recordFault('message', message.type);
    return;
  }
  // IPC replies arrive after the current renderer turn, including effects that subscribe after posting.
  queueMicrotask(() => {
    if (message.type === 'updateSettings') settings = message.settings;
    if (override) {
      handler(message, emit);
      return;
    }
    const reply = replyCheck(message);
    handler(message, (response) => {
      reply.receive(response);
      emit(response);
    });
    if (!reply.complete()) recordFault('message', `${message.type} (no reply)`);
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
    // The app's own answer on macOS, so Settings opens without the Linux and Windows row.
    fileManagerIntegration: async () => null,
    // Logging off is the app's answer when no log file exists, so About renders without a fixture.
    readLogTail: async () => ({ off: true, tail: '' }),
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
      if (key === 'mcpInstall') return missingGroup(key);
      return missing(key);
    },
  });
}
