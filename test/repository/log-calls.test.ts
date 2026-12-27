// A log record never holds an error's text, and its message is fixed text: `event` is made from it.
// See docs/specs/2026-12-26-observability.md §3 and §5.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from '@babel/parser';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');

type Node = { type: string } & Record<string, unknown>;

const isNode = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';

const children = (node: Node): Node[] => Object.values(node).flat().filter(isNode);

/** `a.b.c` for a chain of names; a computed or unnamed part is `*`. */
function path(node: unknown): string {
  if (!isNode(node)) return '*';
  if (node.type === 'Identifier') return String(node.name);
  if (node.type === 'ThisExpression') return 'this';
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return '*';
  return `${path(node.object)}.${node.computed ? '*' : path(node.property)}`;
}

const last = (node: unknown) => path(node).split('.').pop() ?? '';

const LOG_OBJECTS = /^(log|logger|hostLog|linkLog|__conduitLog)$/;
const LEVELS = new Set(['error', 'warn', 'info', 'debug', 'trace', '*']);
// Loggers that are a function, not an object with a method for each level.
const LOG_FUNCTIONS = new Set(['log', 'warn', 'logToHost']);

function isLogCall(call: Node, extra: ReadonlySet<string>): boolean {
  const parts = path(call.callee).split('.');
  const name = parts[parts.length - 1];
  const object = parts[parts.length - 2];
  // `originalLogger` is electron-updater's own, which writes to the console.
  if (object === 'console' || object === 'Math' || object === 'originalLogger') return false;
  if (object && LOG_OBJECTS.test(object) && LEVELS.has(name)) return true;
  return LOG_FUNCTIONS.has(name) || extra.has(name);
}

/** A level or a scope can come before the message; an object or an error comes after it. */
function messageOf(args: Node[]): Node {
  const [first, second] = args;
  const text = first.type === 'StringLiteral' ? String(first.value) : null;
  const followed = !!second && second.type !== 'ObjectExpression';
  const level =
    /^(error|warn|info|debug|trace)$/.test(text ?? '') || /^(level|lvl)$/.test(path(first));
  if (level && followed) return second;
  const scope =
    first.type === 'StringLiteral'
      ? /^[\w.-]+$/.test(text ?? '')
      : /(^|_)SCOPE$/.test(path(first)) || first.type === 'LogicalExpression';
  return scope && followed ? second : first;
}

// A caught value's usual names, and a result's field for one.
const ERROR_NAMES = /^(e|err|error)$/;

/** Does this expression put an error's text in a value? `caught` names the errors in scope. */
function holdsErrorText(node: Node, caught: ReadonlySet<string>): boolean {
  const isCaught = (value: unknown): boolean => {
    if (!isNode(value)) return false;
    if (value.type === 'TSAsExpression') return isCaught(value.expression);
    if (value.type === 'Identifier') return caught.has(String(value.name));
    return ERROR_NAMES.test(path(value).split('.').slice(1).pop() ?? '');
  };
  // The one way in: it reduces the error to type, code and frames.
  if (node.type === 'CallExpression' && last(node.callee) === 'describeError') return false;
  if (node.type === 'CallExpression' && path(node.callee) === 'String') {
    if ((node.arguments as Node[]).some(isCaught)) return true;
  }
  if (node.type === 'TemplateLiteral' && (node.expressions as Node[]).some(isCaught)) return true;
  if (
    (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') &&
    /^(message|stack)$/.test(last(node.property)) &&
    (isCaught(node.object) ||
      path(node.object)
        .split('.')
        .some((part) => caught.has(part)))
  )
    return true;
  // `{ message }` and `detail: message` where `message` was made from an error.
  if (node.type === 'Identifier' && caught.has(`text:${node.name}`)) return true;
  return children(node).some((child) => holdsErrorText(child, caught));
}

/** Whether a value made from `node` is itself the text: not so for a test or a match of it. */
function isText(node: Node, caught: ReadonlySet<string>): boolean {
  if (node.type === 'AwaitExpression') return isText(node.argument as Node, caught);
  if (node.type === 'ConditionalExpression')
    return [node.consequent, node.alternate].some((side) => isText(side as Node, caught));
  if (node.type === 'LogicalExpression' || node.type === 'BinaryExpression')
    return [node.left, node.right].some((side) => isText(side as Node, caught));
  const plain = !/Call|Function|Object|Array/.test(node.type);
  return (plain || path(node.callee) === 'String') && holdsErrorText(node, caught);
}

/** Names bound by a parameter or a declaration pattern. */
function bound(pattern: unknown): string[] {
  if (!isNode(pattern)) return [];
  if (pattern.type === 'Identifier') return [String(pattern.name)];
  return children(pattern).flatMap(bound);
}

type Found = { line: number; name: string; rule: 'message' | 'error text'; forwarded: boolean };

/** The handlers whose first parameter is what was thrown: `.catch(f)`, `.on('error', f)`. */
function handlersOf(call: Node): Node[] {
  const args = call.arguments as Node[];
  const method = last((call.callee as Node).property);
  if (method === 'catch') return args.slice(0, 1);
  if (method === 'then') return args.slice(1, 2);
  return method === 'on' && args[0]?.value === 'error' ? args.slice(1, 2) : [];
}

function check(source: string, extra: ReadonlySet<string> = new Set()): Found[] {
  const tree = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  const found: Found[] = [];
  const thrown = new Set<Node>();

  function walk(node: Node, caught: ReadonlySet<string>, name: string): void {
    let inner = caught;
    let owner = name;
    const add = (names: string[]) => {
      inner = new Set([...inner, ...names]);
    };
    const named = node.key ?? node.id;
    if (isNode(named) && !/^(TS|ClassDeclaration)/.test(node.type)) owner = last(named);
    if (node.type === 'CatchClause') add(bound(node.param));
    if (/Function|Method/.test(node.type) && Array.isArray(node.params)) {
      const params = node.params.flatMap(bound);
      // A parameter hides a name from outside, and is an error only if it is called one.
      inner = new Set([...inner].filter((n) => !params.includes(n.replace(/^text:/, ''))));
      add(params.filter((param, i) => ERROR_NAMES.test(param) || (i === 0 && thrown.has(node))));
    }
    if (node.type === 'BlockStatement' || node.type === 'Program') {
      for (const statement of node.body as Node[]) {
        if (statement.type !== 'VariableDeclaration') continue;
        for (const d of statement.declarations as Node[]) {
          if (isNode(d.init) && isNode(d.id) && d.id.type === 'Identifier') {
            if (isText(d.init, inner)) add([`text:${d.id.name}`]);
          }
        }
      }
    }
    if (/CallExpression$/.test(node.type)) {
      for (const handler of handlersOf(node)) thrown.add(handler);
      const args = node.arguments as Node[];
      if (args.length && isLogCall(node, extra)) {
        const line = (node.loc as { start: { line: number } }).start.line;
        const message = extra.has(last(node.callee)) ? args[0] : messageOf(args);
        const forwarded = /^(Identifier|MemberExpression)$/.test(message.type);
        if (message.type !== 'StringLiteral')
          found.push({ line, name: owner, rule: 'message', forwarded });
        if (args.some((arg) => holdsErrorText(arg, inner)))
          found.push({ line, name: owner, rule: 'error text', forwarded: false });
      }
    }
    for (const child of children(node)) walk(child, inner, owner);
  }

  walk(tree.program as unknown as Node, new Set(), '');
  return found;
}

/**
 * A function that only passes a message on, so it may name a variable as its message. Its callers
 * are checked instead: the ones not called `log` or `warn` are named here.
 */
const FORWARDERS: { file: string; name: string; why: string; callers?: [string, string] }[] = [
  {
    file: 'apps/desktop/main/main.ts',
    name: 'log',
    why: "drag-out's log calls",
  },
  { file: 'apps/desktop/main/main.ts', name: 'appLog', why: 'the app client of the server' },
  { file: 'apps/desktop/main/main.ts', name: 'handle', why: "the window's own log calls" },
  {
    file: 'apps/desktop/main/main.ts',
    name: 'onUpdaterEvent',
    why: "the updater's event names",
    callers: ['apps/desktop/main/updater.ts', 'onEvent'],
  },
  {
    file: 'apps/desktop/main/source-control/repo-tracker-host.ts',
    name: 'log',
    why: "the repo tracker's log calls",
  },
  { file: 'apps/engine/services.ts', name: 'warn', why: "the agent runtime's warnings" },
  {
    file: 'apps/engine/services.ts',
    name: 'trash',
    why: 'the two messages of a slow trash',
    callers: ['apps/engine/workbench/files/trash.ts', 'tell'],
  },
  { file: 'apps/engine/mcp/index.ts', name: 'warn', why: "the token and binding stores' warnings" },
  { file: 'apps/engine/mcp/install.ts', name: 'setup', why: "agent setup's warnings" },
  {
    file: 'apps/engine/domain/limit-rules-file.ts',
    name: 'reject',
    why: 'why a file was refused',
    callers: ['apps/engine/domain/limit-rules-file.ts', 'reject'],
  },
  {
    file: 'apps/engine/domain/index.ts',
    name: 'settingsStore',
    why: "the settings store's messages",
    callers: ['apps/engine/domain/server-settings.ts', 'onError'],
  },
  {
    file: 'apps/engine/domain/index.ts',
    name: 'createDomain',
    why: "the start's warnings",
  },
  {
    file: 'apps/engine/domain/index.ts',
    name: 'error',
    why: 'what is wrong with agents.json',
    callers: ['packages/workspace/config.ts', 'error'],
  },
  {
    file: 'apps/engine/domain/index.ts',
    name: 'warn',
    why: 'agents.json, identity, scheduler and feed gap warnings',
  },
  { file: 'apps/engine/domain/index.ts', name: 'info', why: "the scheduler's log calls" },
  { file: 'apps/engine/domain/index.ts', name: 'debug', why: "the scheduler's log calls" },
  {
    file: 'apps/engine/conduit-mcp/host.ts',
    name: 'warn',
    why: 'tool, request, policy and identity warnings',
  },
  { file: 'apps/engine/conduit-mcp/host.ts', name: 'info', why: "the identity's log calls" },
  { file: 'apps/engine/domain/limit-rules-file.ts', name: 'log', why: "the watcher's messages" },
  { file: 'apps/engine/workbench/host.ts', name: 'warn', why: "the workbench's warnings" },
  {
    file: 'apps/engine/workbench/host.ts',
    name: 'note',
    why: 'what was indexed',
    callers: ['apps/engine/workbench/search/source-index.ts', 'note'],
  },
  { file: 'apps/engine/workbench/host.ts', name: 'debug', why: "the path links' log calls" },
  {
    file: 'apps/engine/workbench/config/config-service.ts',
    name: 'flush',
    why: 'an area’s name, not a message: services.ts gives that',
  },
  {
    file: 'apps/engine/conduit-mcp/permission-machines.ts',
    name: 'kept',
    why: 'passes the error itself: host.ts gives the message',
  },
  {
    file: 'apps/engine/conduit-mcp/permission-machines.ts',
    name: 'createPermissionMachines',
    why: 'passes the error itself: host.ts gives the message',
  },
  {
    file: 'packages/node-support/watch-dir.ts',
    name: 'fail',
    why: "the watcher's two fixed messages",
  },
  { file: 'packages/client/log.ts', name: 'emit', why: "the window's logger" },
  { file: 'packages/client/bridge.ts', name: 'writes', why: "the remote transport's log calls" },
  {
    file: 'packages/client/terminal/terminal-fonts.ts',
    name: 'warn',
    why: "the font loader's warnings",
  },
  {
    file: 'packages/client/terminal/terminal-gpu.ts',
    name: 'log',
    why: "the GPU pool's log calls",
  },
];

/** `log` calls in these write words for a person or a string for a forwarder, not records. */
const WORDS: { file: string; why: string }[] = [
  { file: 'apps/engine/supervise.ts', why: "the supervisor's terminal" },
  { file: 'apps/engine/lifecycle/ensure-server.ts', why: "the command line's stderr" },
  { file: 'apps/engine/tray/relay.ts', why: 'tray.log' },
  { file: 'apps/engine/tray/hc-poll.ts', why: 'tray.log' },
  { file: 'apps/engine/tray/helper-process.ts', why: 'tray.log' },
  { file: 'apps/engine/tray-channel.ts', why: 'the record keeps none of the string (main.ts)' },
  { file: 'apps/engine/runtime/runtime.ts', why: 'services.ts keeps what precedes the error' },
  { file: 'apps/engine/library/reader.ts', why: 'its `warn` tells the person; nothing is logged' },
  { file: 'apps/engine/scrollback/index.ts', why: 'services.ts keeps what precedes the error' },
  { file: 'apps/desktop/main/workbench/close-guard.ts', why: 'main.ts records its own strings' },
  { file: 'packages/client/shell/quit-responder.ts', why: 'app.tsx records its own string' },
  { file: 'packages/runtime/hc-cli.ts', why: 'the record keeps what hcDetail allows' },
  { file: 'packages/workspace/hc-client/index.ts', why: 'the record keeps what hcDetail allows' },
  { file: 'packages/workspace/hc-client/stream.ts', why: 'the record keeps what hcDetail allows' },
  {
    file: 'packages/workspace/hc-client/subscription.ts',
    why: 'the record keeps what hcDetail allows',
  },
  {
    file: 'packages/node-support/workbench/lsp-watcher.ts',
    why: 'window-lsp.ts gives it a logger that drops everything',
  },
  {
    file: 'packages/node-support/workbench/project-watcher.ts',
    why: 'no caller gives it a logger',
  },
  { file: 'packages/workspace/source-control/git-history.ts', why: 'the console' },
  { file: 'packages/workspace/source-control/git-info.ts', why: 'the console' },
];

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (/^(node_modules|out|dist|cloud|testing)$/.test(entry.name)) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|stories|fake|d)\.tsx?$/.test(entry.name)
      ? [relative(root, full).replaceAll('\\', '/')]
      : [];
  });

it('has no log call with a changing message or an error’s text', () => {
  const problems: string[] = [];
  const used = new Set<object | string>();
  for (const file of [...sources(join(root, 'apps')), ...sources(join(root, 'packages'))]) {
    const extra = new Set(
      FORWARDERS.flatMap((f) => (f.callers?.[0] === file ? [f.callers[1]] : [])),
    );
    for (const found of check(readFileSync(join(root, file), 'utf8'), extra)) {
      const listed =
        WORDS.find((w) => w.file === file) ??
        (found.rule === 'message' && found.forwarded
          ? FORWARDERS.find((f) => f.file === file && f.name === found.name)
          : undefined);
      if (listed) used.add(listed);
      else problems.push(`${file}:${found.line} ${found.rule} (in ${found.name})`);
    }
  }
  expect(problems).toEqual([]);
  const stale = [...FORWARDERS, ...WORDS].filter((entry) => !used.has(entry));
  expect(stale).toEqual([]);
});

// Conduit Cloud writes declared events only (apps/cloud/log.ts). `conduit-cloud` speaks to a person.
it('has no console call in Conduit Cloud', () => {
  const cloud = join(root, 'apps/cloud');
  const found = readdirSync(cloud, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.ts$/.test(file) && !/(\.test\.ts|^operations\/command\.ts)$/.test(file))
    .filter((file) => /\bconsole\s*[.[]/.test(readFileSync(join(cloud, file), 'utf8')));
  expect(found).toEqual([]);
});

it.each([
  ['a template message', 'log.warn("a", `b $' + '{c}`)'],
  ['a variable message', 'deps.log.info(message, { a })'],
  ['a chosen message', 'log.error("a", x ? "b" : "c", {})'],
  ['a function logger', 'd.log("warn", `b $' + '{c}`, {})'],
  ['a string logger', 'this.deps.log(`b $' + '{c}`)'],
  ['an optional call', 'd.log.warn?.("a", message)'],
])('finds %s', (_, source) => {
  expect(check(source).map((f) => f.rule)).toContain('message');
});

it.each([
  ['String of an error', 'try {} catch (e) { log.warn("a", "b", { why: String(e) }) }'],
  ['a template of one', 'p.catch((x) => log.warn("a", "b", { why: `no: $' + '{x}` }))'],
  ['an awaited one', 'const why = await String(e.error); log.warn("a", "b", { why })'],
  ['its message', 'p.then(ok, (x) => log.warn("a", "b", { why: x.message }))'],
  ['its stack', 'child.on("error", (x) => log.warn("a", "b", { at: x.stack }))'],
  ['a result’s error', 'log.warn("a", "b", { why: String(r.error) })'],
  [
    'text made before the call',
    'try {} catch (e) { const why = e instanceof Error ? e.message : ""; log.warn("a", "b", { why }) }',
  ],
])('finds %s', (_, source) => {
  expect(check(source).map((f) => f.rule)).toEqual(['error text']);
});

it('passes the error itself, a described one and fixed text', () => {
  const source = `try {} catch (error) {
    log.warn('a', 'b', { error });
    log.warn('a', 'b', { error: describeError(error), code: (error as E).code });
    deps.log.warn('b', { detail: message });
    const result = await (async () => { try { return a(); } catch (e) { return String(e); } })();
    log.info('a', 'b', { ok: result.ok });
  }`;
  expect(check(source)).toEqual([]);
});
