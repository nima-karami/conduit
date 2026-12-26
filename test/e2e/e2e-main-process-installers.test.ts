import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import { expect, it } from 'vitest';

type AstNode = {
  type: string;
  name?: string;
  id?: AstNode;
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

function walk(
  value: unknown,
  visit: (node: AstNode, owner?: string) => void,
  owner?: string,
): void {
  if (Array.isArray(value)) {
    for (const child of value) walk(child, visit, owner);
  } else if (value && typeof value === 'object' && 'type' in value) {
    const node = value as AstNode;
    if (node.type === 'FunctionDeclaration') owner = node.id?.name;
    visit(node, owner);
    for (const child of Object.values(node)) walk(child, visit, owner);
  }
}

function violationsIn(source: string, path = '') {
  const bareCalls: number[] = [];
  const lines: number[] = [];
  walk(parse(source, { sourceType: 'module' }), (node, owner) => {
    const callee = node.callee;
    const receiver = callee?.object && source.slice(callee.object.start, callee.object.end);
    const method = callee?.property?.name ?? callee?.property?.value;
    const bare =
      receiver &&
      /(^|\.)(app|[\w$]+App)\d*$/.test(receiver) &&
      (method === 'evaluate' || method === 'evaluateHandle');
    const helper = path === 'main-process-patch.mjs';
    if (bare && !(helper && owner === 'evaluateMain' && method === 'evaluateHandle'))
      bareCalls.push(node.loc.start.line);
    if (helper && owner === 'patchMain' && callee?.name === 'evaluateMain') return;
    if (!bare && callee?.name !== 'evaluateMain') return;
    const callback = node.arguments?.[bare ? 0 : 1];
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
  return { installers: lines, bareCalls };
}

it('allows Electron reads and renderer evaluation while detecting Electron fixture installers', () => {
  expect(
    violationsIn(`
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    page.evaluate(() => window.on('focus', () => {}));
    app.evaluate(({ ipcMain }) => ipcMain.on('fixture', () => {}));
    launch.app.evaluateHandle(({ dialog }) => { dialog.showOpenDialog = async () => ({}); });
    patchMain(app, ({ ipcMain }) => ipcMain.on('fixture', () => {}));
    annApp.evaluate(() => setInterval(() => {}, 100));
    launchedApp.evaluate(install);
    launchedApp.evaluate(() => clearInterval(globalThis.timer));
    evaluateMain(app, ({ ipcMain }) => ipcMain.on("fixture", () => {}));
  `).installers,
  ).toEqual([4, 5, 7, 8, 10]);
});

it('routes Electron main evaluations through evaluateMain', () => {
  expect(
    violationsIn(
      `page.evaluate(fn);
    app1
      .evaluate(fn);
    launched.app['evaluate'](fn);
    electronApp.evaluateHandle(fn);`,
    ).bareCalls,
  ).toEqual([2, 4, 5]);
});

it('uses evaluateMain for Electron reads and patchMain for fixture installs', () => {
  const root = join('test', 'e2e');
  const violations = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.mjs'))
    .flatMap((path) => {
      const { installers, bareCalls } = violationsIn(readFileSync(join(root, path), 'utf8'), path);
      return [
        ...installers.map((line) => `${path}:${line} use patchMain`),
        ...bareCalls.map((line) => `${path}:${line} use evaluateMain`),
      ];
    });
  expect(violations).toEqual([]);
});
