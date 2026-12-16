/**
 * remarkAlerts — GitHub-style alert/admonition support for the Markdown viewer.
 *
 * Turns a blockquote whose first line is `[!NOTE]` (or TIP/IMPORTANT/WARNING/CAUTION)
 * into a themed callout: a `div.markdown-alert.markdown-alert-<type>` with a
 * `div.markdown-alert-title` (icon via CSS + label) ahead of the body. Plain
 * blockquotes are left untouched.
 *
 * Dep-free (mirrors md-reveal.ts): minimal mdast types inline, a hand-rolled walker,
 * no unist-util-visit. The detection helpers are pure so they unit-test without a DOM.
 */

import { type AlertMdNode, type AlertType, takeBlockquoteAlert } from '../src/md-alert-marker';

export { type AlertType, matchAlertType } from '../src/md-alert-marker';

/** GitHub's title-cased label for a type ("note" → "Note"). */
export function alertLabel(type: AlertType): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/** Build the title node (`div.markdown-alert-title` carrying the label). */
function makeTitle(type: AlertType): AlertMdNode {
  return {
    type: 'paragraph',
    data: { hName: 'div', hProperties: { className: ['markdown-alert-title'] } },
    children: [{ type: 'text', value: alertLabel(type) }],
  };
}

function transformBlockquote(node: AlertMdNode, source?: string) {
  const alert = takeBlockquoteAlert(node, source);
  if (!alert) return;
  const { type } = alert;

  node.data = node.data ?? {};
  node.data.hName = 'div';
  node.data.hProperties = {
    className: ['markdown-alert', `markdown-alert-${type}`],
    role: 'note',
  };
  node.children?.unshift(makeTitle(type));
}

function walk(node: AlertMdNode, source?: string): void {
  if (node.type === 'blockquote') transformBlockquote(node, source);
  for (const child of node.children ?? []) walk(child, source);
}

/** remark plugin entry. Add to `remarkPlugins`. */
export function remarkAlerts() {
  return (tree: AlertMdNode, file?: { toString(): string }): void => {
    walk(tree, file?.toString().replace(/^\uFEFF/, ''));
  };
}
