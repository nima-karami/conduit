import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseSync, Visitor } from 'oxc-parser';

// Baseline locations survive the renderer move. Dynamic labels stay as source expressions so a
// translated string, a conditional label or a menu populated at runtime is still traceable.
const revision = '841f53dfd8d3220b3edd4a30ae3459e8679b323f';
const fixture = 'test/fixtures/action-inventory.json';
const shell = 'apps/desktop/main/shell/app-menu.ts';
const original = 'apps/desktop/renderer/';
const client = 'packages/client/';
const textOf = (node) => (node?.type === 'Literal' ? String(node.value) : undefined);
const clean = (text) => text.replace(/\s+/g, ' ').trim();

export function extractActions(file, text) {
  const parsed = parseSync(file, text);
  if (parsed.errors.length) throw Error(file + ': ' + parsed.errors[0].message);
  const actions = [];
  const read = (node) => (node ? (textOf(node) ?? clean(text.slice(node.start, node.end))) : '');
  const add = (node, kind, label, details = {}) => {
    const line = text.slice(0, node.start).split('\n').length;
    actions.push({ file, line, kind, label, ...details });
  };
  const registered = new Set();
  new Visitor({
    JSXElement(node) {
      const el = node.openingElement;
      const tag = read(el.name);
      const attrs = new Map(
        el.attributes
          .filter((a) => a.type === 'JSXAttribute')
          .map((a) => [read(a.name), read(a.value?.expression ?? a.value)]),
      );
      const role = attrs.get('role');
      const event = [...attrs.keys()].find((k) =>
        /^on(Click|DoubleClick|Change|Select|Press|Submit|Toggle|Activate|ContextMenu|PointerDown|MouseDown|KeyDown)$/.test(
          k,
        ),
      );
      if (
        !event &&
        !/^(button|input|textarea|select|option|a|summary)$|(?:Button|Toggle|MenuItem|Switch|Checkbox|Select|Slider|Radio|Picker|Tab)$/.test(
          tag,
        ) &&
        !/^(button|menuitem|option|link|tab|switch|checkbox|radio|slider)$/.test(role ?? '')
      )
        return;
      const children = node.children
        .filter((c) => c.type === 'JSXText' || c.type === 'JSXExpressionContainer')
        .map(read)
        .join(' ')
        .trim();
      const label =
        ['aria-label', 'title', 'label', 'tooltip', 'placeholder', 'name', 'id']
          .map((a) => attrs.get(a))
          .find(Boolean) ||
        children ||
        attrs.get('className') ||
        attrs.get(event) ||
        tag;
      add(
        el,
        role?.startsWith('menuitem') || tag.endsWith('MenuItem') ? 'menu' : 'control',
        label,
        { tag, ...(event ? { event } : {}) },
      );
    },
    ObjectExpression(node) {
      if (registered.has(node)) return;
      const props = new Map(
        node.properties
          .filter((p) => p.type === 'Property')
          .map((p) => [read(p.key), read(p.value)]),
      );
      const id = props.get('id'),
        label = props.get('label');
      if (props.has('defaultCombo') && id) {
        add(node, 'shortcut', props.get('description') || id, {
          id,
          binding: props.get('defaultCombo'),
        });
        if (
          file.endsWith('/shortcuts.ts') &&
          text.slice(0, node.start).lastIndexOf('const WORKSPACE_NAVIGATION_ACTIONS') >
            text.slice(0, node.start).lastIndexOf('const SHORTCUT_ACTIONS')
        )
          add(node, 'palette', props.get('description'), { id: 'cmd:' + id });
      } else if (
        id &&
        (id.includes('cmd:') ||
          props.get('group') === 'Commands' ||
          (props.has('run') && props.has('title')))
      ) {
        add(node, 'palette', props.get('title') || id, { id });
      } else if (
        label &&
        [
          'click',
          'role',
          'onClick',
          'onSelect',
          'submenu',
          'actionId',
          'children',
          'run',
          'action',
        ].some((k) => props.has(k))
      ) {
        add(node, 'menu', label, {
          id: id || props.get('actionId') || props.get('role'),
          binding: props.get('accelerator'),
        });
      }
    },
    CallExpression(node) {
      const name = read(node.callee);
      const [id, label] = node.arguments.map(read);
      if ((name === 'command' && file === shell) || (name === 'item' && file.includes('menu.')))
        add(node, 'menu', label || id, { id });
      if (name.endsWith('.addAction') || name.endsWith('.addCommand')) {
        const definition = node.arguments[0];
        if (definition.type !== 'ObjectExpression') {
          add(node, 'command', label || id, { binding: id });
          return;
        }
        registered.add(definition);
        const props = new Map(
          definition.properties
            .filter((p) => p.type === 'Property')
            .map((p) => [read(p.key), read(p.value)]),
        );
        const command = props.get('id');
        add(node, 'command', props.get('label') || command, {
          id: command,
          binding: props.get('keybindings'),
        });
      }
    },
  }).visit(parsed.program);
  return actions;
}

// Count duplicate controls separately. Their source lines can move without an action disappearing.
export function missingActions(baseline, current) {
  const key = ({ kind, label, id, binding, tag }) =>
    JSON.stringify([kind, id || label, binding, tag]);
  const counts = new Map();
  for (const entry of current) {
    const k = key(entry);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return baseline.filter((entry) => {
    const k = key(entry),
      left = counts.get(k) ?? 0;
    if (!left) return true;
    counts.set(k, left - 1);
    return false;
  });
}
function collect(baseline) {
  const root = baseline ? original : client;
  const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 64 * 1024 * 1024 });
  const paths = git(
    baseline
      ? ['ls-tree', '-r', '--name-only', revision, '--', root, shell]
      : ['ls-files', '--', root, shell],
  )
    .toString()
    .trim()
    .split('\n')
    .filter((file) => /\.[jt]sx?$/.test(file) && !/(?:\.test|\.d|\.stories)\.[jt]sx?$/.test(file));
  if (!baseline) return paths.flatMap((file) => extractActions(file, readFileSync(file, 'utf8')));
  // One Git process avoids a checkout and one child process per source file.
  const blobs = git(
    ['cat-file', '--batch'],
    paths.map((file) => revision + ':' + file + '\n').join(''),
  );
  let offset = 0;
  return paths.flatMap((file) => {
    const end = blobs.indexOf(10, offset);
    const size = Number(blobs.toString('utf8', offset, end).split(' ')[2]);
    if (!Number.isInteger(size)) throw Error('Missing source ' + file);
    offset = end + 1 + size + 1;
    return extractActions(file, blobs.toString('utf8', end + 1, offset - 1));
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--write')) {
    const actions = collect(true);
    writeFileSync(fixture, JSON.stringify({ revision, actions }, null, 2) + '\n');
    console.log('Recorded', actions.length, 'action locations');
  } else {
    const { actions } = JSON.parse(readFileSync(fixture, 'utf8'));
    const missing = missingActions(actions, collect(false));
    for (const row of missing) console.error(row.file + ':' + row.line, row.kind, row.label);
    console.log(missing.length, 'missing of', actions.length);
    if (missing.length) process.exitCode = 1;
  }
}
