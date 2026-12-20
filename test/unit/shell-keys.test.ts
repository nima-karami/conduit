import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import { describe, expect, it } from 'vitest';

/**
 * React tells the children of one element apart by key, and two siblings with the same key make it
 * mount one twice: an OS-open picker keyed by its request number stayed on screen twice beside an
 * error dialog with that number. So every keyed child of `.shell` starts its key with its own kind.
 * Children may share a kind only with the same key, as the modal slot's dialogs do: one counter.
 */
// A Babel node, read only through the few fields below.
type Node = { type: string; [field: string]: unknown };

const code = readFileSync(join(__dirname, '..', '..', 'webview', 'app.tsx'), 'utf8');
const ast = parse(code, {
  sourceType: 'module',
  plugins: ['typescript', 'jsx'],
}) as unknown as Node;
const text = (node: Node) => code.slice(node.start as number, node.end as number);
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';
const fields = (node: Node) =>
  Object.entries(node)
    .filter(
      ([name]) => !['loc', 'leadingComments', 'trailingComments', 'innerComments'].includes(name),
    )
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .filter(isNode);
const attribute = (element: Node, name: string) =>
  ((element.openingElement as Node).attributes as Node[]).find(
    (a) => a.type === 'JSXAttribute' && (a.name as Node).name === name,
  );

function shell(): Node {
  const found: Node[] = [];
  const visit = (node: Node) => {
    const className = node.type === 'JSXElement' ? attribute(node, 'className') : undefined;
    if (className && (className.value as Node | null)?.value === 'shell') found.push(node);
    else fields(node).forEach(visit);
  };
  visit(ast);
  if (found.length !== 1) throw new Error(`${found.length} .shell elements in app.tsx`);
  return found[0] as Node;
}

/** Names rendered under `.shell` whose keys can't meet its children's. */
const NAMED = new Map([
  ['linkDialogs', 'a fragment (use-links.tsx): React keys its children in their own list'],
]);
/** Spreads onto a `.shell` child whose type has no `key`. */
const SPREADS = new Map([['modal.props', 'DirtyCloseDialogProps, which has no key']]);

/**
 * The elements React places directly under `.shell`, through `&&`, `?:` and functions called on
 * the spot. A name or another call could bring keys this can't see, so each one is a problem.
 */
function children(parent: Node): { elements: Node[]; unseen: string[] } {
  const elements: Node[] = [];
  const unseen: string[] = [];
  const returned = (body: Node): Node[] => {
    if (body.type !== 'BlockStatement') return [body];
    const out: Node[] = [];
    const visit = (node: Node) => {
      if (node.type === 'ReturnStatement' && node.argument) out.push(node.argument as Node);
      else if (!node.type.includes('Function')) fields(node).forEach(visit);
    };
    visit(body);
    return out;
  };
  const rendered = (node: Node): void => {
    switch (node.type) {
      case 'JSXElement':
        elements.push(node);
        return;
      case 'JSXFragment':
      case 'JSXExpressionContainer':
        (node.type === 'JSXFragment'
          ? (node.children as Node[])
          : [node.expression as Node]
        ).forEach(rendered);
        return;
      case 'LogicalExpression':
        // `a && b` renders `b` or a falsy `a`; `a || b` and `a ?? b` render either.
        if (node.operator !== '&&') rendered(node.left as Node);
        rendered(node.right as Node);
        return;
      case 'ConditionalExpression':
        rendered(node.consequent as Node);
        rendered(node.alternate as Node);
        return;
      case 'CallExpression': {
        const callee = node.callee as Node;
        if (callee.type === 'ArrowFunctionExpression' || callee.type === 'FunctionExpression')
          returned(callee.body as Node).forEach(rendered);
        else unseen.push(`a call: ${text(node).slice(0, 60)}`);
        return;
      }
      case 'Identifier':
        if (!NAMED.has(node.name as string)) unseen.push(`a name: ${node.name}`);
        return;
      case 'JSXText':
      case 'JSXEmptyExpression':
      case 'NullLiteral':
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral':
        return;
      default:
        unseen.push(`${node.type}: ${text(node).slice(0, 60)}`);
    }
  };
  (parent.children as Node[]).forEach(rendered);
  return { elements, unseen };
}

/** The kinds a key can start with: `kind:` before a value, or a whole string. */
function kinds(key: Node): string[] | null {
  if (key.type === 'ConditionalExpression') {
    const a = kinds(key.consequent as Node);
    const b = kinds(key.alternate as Node);
    return a && b ? [...a, ...b] : null;
  }
  if (key.type === 'StringLiteral') return [key.value as string];
  if (key.type === 'TemplateLiteral') {
    const [first] = key.quasis as Node[];
    const head = first ? (first.value as { cooked: string }).cooked : '';
    const kind = /^([a-z-]+):/.exec(head)?.[1];
    return kind ? [kind] : null;
  }
  return null;
}

describe('.shell in app.tsx', () => {
  const { elements, unseen } = children(shell());
  const keyed = elements.flatMap((element) => {
    const key = attribute(element, 'key');
    if (!key) return [];
    const value = key.value as Node;
    const expression = value.type === 'JSXExpressionContainer' ? (value.expression as Node) : value;
    return [
      { name: text((element.openingElement as Node).name as Node), key: text(value), expression },
    ];
  });

  it('has keyed children to check', () => {
    expect(keyed.length).toBeGreaterThan(2);
  });

  it('renders nothing whose keys it cannot see', () => {
    const spreads = elements.flatMap((element) =>
      ((element.openingElement as Node).attributes as Node[]).filter(
        (a) => a.type === 'JSXSpreadAttribute' && !SPREADS.has(text(a.argument as Node)),
      ),
    );
    expect([
      ...unseen,
      ...spreads.map((spread) => `a spread that may hold a key: ${text(spread)}`),
    ]).toEqual([]);
  });

  it('starts every child key with its kind, and no two children share one', () => {
    const owner = new Map<string, { name: string; key: string }>();
    const unclear: string[] = [];
    for (const { name, key, expression } of keyed) {
      const found = kinds(expression);
      if (!found) {
        unclear.push(`${name} key=${key}`);
        continue;
      }
      for (const kind of found) {
        const other = owner.get(kind);
        if (other && other.key !== key) unclear.push(`${name} and ${other.name} share "${kind}"`);
        owner.set(kind, { name, key });
      }
    }
    expect(unclear).toEqual([]);
  });
});
