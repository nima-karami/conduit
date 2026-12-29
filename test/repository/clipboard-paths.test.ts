import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { type Node, parseSync, Visitor } from 'oxc-parser/src-js/index.js';
import { expect, it } from 'vitest';
import { isProductionSource } from '../helpers/production-source';

const root = 'packages/client';

// These calls copy text that is not a filesystem path, or forward text already formatted
// at the path-producing call site. Keep the exceptions specific to a file and argument.
const exceptions: Record<string, Record<string, string>> = {
  'app.tsx': { text: 'clipboard callback shared with Explorer', 's.name': 'agent name' },
  'dashboard/machines/add-machine.tsx': { command: 'machine setup command' },
  'dashboard/people/use-invites.tsx': { 'made.value.url': 'invitation URL' },
  'editor/code-viewer.tsx': { text: 'editor selection' },
  'editor/use-kept-text.ts': { text: 'unsaved file contents' },
  'html/html-viewer.tsx': { 'params.linkURL': 'web link URL' },
  'images/image-viewer.tsx': {
    name: 'image basename',
    text: 'image clipboard callback whose path caller formats its argument',
  },
  'markdown/markdown-viewer.tsx': {
    text: 'code block or Markdown text',
    'refused.blockText': 'refused Markdown block',
  },
  'markdown/md-editor-views.tsx': { '`${node.textContent}\\n`': 'rendered Markdown content' },
  'monaco/monaco-commands.ts': { text: 'editor selection' },
  'messages/message-thread.tsx': { 'm.body': 'message text', 'm.messageId': 'message ID' },
  'new-session/new-session-modal.tsx': { 'state.firstMessage': 'agent prompt' },
  'pages/links-replaced.tsx': { text: 'machine repair command' },
  'plans/plan-view.tsx': { text: 'Markdown handoff whose builder formats its path fields' },
  'remote/remote-pane.tsx': { selection: 'terminal selection' },
  'review/review-view.tsx': { md: 'Markdown handoff whose builder formats its file headings' },
  'settings/sections/about.tsx': { 'state.tail': 'log text' },
  'sharing/invite-dialog.tsx': { url: 'invitation URL' },
  'source-control/commit-view.tsx': { 'commit.sha': 'commit ID' },
  'terminal/terminal-pane.tsx': { sel: 'terminal selection' },
  'web/load-failure.tsx': { '`${desc} (${code})`': 'network error code' },
};

const writers = new Set(['writeText', 'copyText', 'copyToClipboard', 'onCopyText']);

function nameOf(node: Node): string | undefined {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && node.property.type === 'Identifier')
    return node.property.name;
}

function isFormatted(node: Node): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = nameOf(node.callee);
  return (
    callee === 'clipboardPathText' ||
    (callee === 'baseName' && node.arguments.length === 1 && isFormatted(node.arguments[0]))
  );
}

it('formats filesystem paths before copying them to the clipboard', () => {
  const unreviewed: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !isProductionSource(entry.name) || !/\.tsx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path).split(sep).join('/');
    const source = readFileSync(path, 'utf8');
    const parsed = parseSync(path, source);
    if (parsed.errors.length) throw Error(`${file}: ${parsed.errors[0].message}`);
    new Visitor({
      CallExpression(node) {
        const writer = nameOf(node.callee);
        const arg = node.arguments[0];
        if (!writer || !writers.has(writer) || !arg || isFormatted(arg)) return;
        if (writer === 'writeText' && node.callee.type !== 'MemberExpression') return;
        const text = source.slice(arg.start, arg.end);
        if (Object.hasOwn(exceptions[file] ?? {}, text)) return;
        const line = source.slice(0, node.start).split('\n').length;
        unreviewed.push(`${file}:${line} ${writer}(${text})`);
      },
    }).visit(parsed.program);
  }
  expect(unreviewed).toEqual([]);
});
