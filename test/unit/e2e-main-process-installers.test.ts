import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import { expect, it } from 'vitest';

type AstNode = {
  type: string;
  name?: string;
  value?: string;
  start: number;
  end: number;
  loc: { start: { line: number } };
  callee?: AstNode;
  object?: AstNode;
  property?: AstNode;
  arguments?: AstNode[];
  body?: AstNode;
  left?: AstNode;
  right?: AstNode;
};

const fixtureHooks = new Set([
  'addListener',
  'handle',
  'handleOnce',
  'on',
  'onBeforeRequest',
  'onHeadersReceived',
  'once',
  'prependListener',
  'prependOnceListener',
  'registerFileProtocol',
  'interceptFileProtocol',
]);
const functionNode = (node?: AstNode) =>
  node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

function walk(value: unknown, visit: (node: AstNode) => void): void {
  if (Array.isArray(value)) {
    for (const child of value) walk(child, visit);
  } else if (value && typeof value === 'object' && 'type' in value) {
    const node = value as AstNode;
    visit(node);
    for (const child of Object.values(node)) walk(child, visit);
  }
}

function misplacedInstallers(source: string): number[] {
  const lines: number[] = [];
  walk(parse(source, { sourceType: 'module' }), (node) => {
    const callee = node.callee;
    const receiver = callee?.object && source.slice(callee.object.start, callee.object.end);
    const method = callee?.property?.name ?? callee?.property?.value;
    const callback = node.arguments?.[0];
    if (
      !receiver ||
      !/(^|\.)(app|[\w$]+App)$/.test(receiver) ||
      (method !== 'evaluate' && method !== 'evaluateHandle')
    )
      return;
    // Keep raw reads inline so the guard can inspect their effects.
    let installs = !functionNode(callback);
    walk(callback?.body, (part) => {
      const hook = part.callee?.property?.name ?? part.callee?.property?.value;
      installs ||=
        (hook !== undefined && fixtureHooks.has(hook)) ||
        (part.callee?.name ?? hook) === 'setInterval' ||
        (part.type === 'AssignmentExpression' &&
          part.left?.type === 'MemberExpression' &&
          functionNode(part.right));
    });
    if (installs) lines.push(node.loc.start.line);
  });
  return lines;
}

it('allows Electron reads and renderer evaluation while detecting Electron fixture installers', () => {
  expect(
    misplacedInstallers(`
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    page.evaluate(() => window.on('focus', () => {}));
    app.evaluate(({ ipcMain }) => ipcMain.on('fixture', () => {}));
    launch.app.evaluateHandle(({ dialog }) => { dialog.showOpenDialog = async () => ({}); });
    patchMain(app, ({ ipcMain }) => ipcMain.on('fixture', () => {}));
    annApp.evaluate(() => setInterval(() => {}, 100));
    launchedApp.evaluate(install);
    launchedApp.evaluate(() => clearInterval(globalThis.timer));
  `),
  ).toEqual([4, 5, 7, 8]);
});

it('installs Electron main fixtures through patchMain', () => {
  const root = join('test', 'e2e');
  const violations = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.mjs'))
    .flatMap((path) =>
      misplacedInstallers(readFileSync(join(root, path), 'utf8')).map((line) => `${path}:${line}`),
    );
  expect(violations).toEqual([]);
});
