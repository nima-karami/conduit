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

const ALERT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

const MARKER_RE = /^\[!(note|tip|important|warning|caution)\]/i;

/** The alert type named by a leading `[!TYPE]` marker, or null when absent/unknown. */
export function matchAlertType(text: string): AlertType | null {
  const m = MARKER_RE.exec(text);
  if (!m) return null;
  return m[1].toLowerCase() as AlertType;
}

/** GitHub's title-cased label for a type ("note" → "Note"). */
export function alertLabel(type: AlertType): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

interface MdNode {
  type: string;
  value?: unknown;
  children?: MdNode[];
  position?: { start: { offset?: number } };
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

function blockquoteMarker(node: MdNode, source?: string) {
  const paragraph = node.children?.[0];
  const first = paragraph?.children?.[0];
  if (node.type !== 'blockquote' || paragraph?.type !== 'paragraph' || !first) return null;
  const offset = first.position?.start.offset;
  const literal =
    source !== undefined && offset !== undefined
      ? source.slice(offset)
      : first.type === 'text' && typeof first.value === 'string'
        ? first.value
        : '';
  const marker = MARKER_RE.exec(literal)?.[0];
  if (!marker) return null;
  const next = literal[marker.length];
  if (next === '(' || next === '[') return null;
  const type = matchAlertType(marker);
  return type ? { type, marker, paragraph, first } : null;
}

export function blockquoteAlertType(node: MdNode, source: string): AlertType | null {
  return blockquoteMarker(node, source)?.type ?? null;
}

export function takeBlockquoteAlert(node: MdNode, source?: string) {
  const alert = blockquoteMarker(node, source);
  if (!alert) return null;
  const { paragraph, first, marker, type } = alert;
  const children = paragraph.children;
  if (!children) return null;
  if (first.type === 'text' && typeof first.value === 'string') {
    first.value = first.value.slice(marker.length).replace(/^\r?\n/, '');
    if (first.value === '') children.shift();
  } else {
    // A matching shortcut definition must not consume a literal alert marker.
    children.shift();
    const body = children[0];
    if (body?.type === 'text' && typeof body.value === 'string') {
      body.value = body.value.replace(/^\r?\n/, '');
      if (body.value === '') children.shift();
    }
  }
  if (!children.length) node.children?.shift();
  return { type, marker };
}

/** Build the title node (`div.markdown-alert-title` carrying the label). */
function makeTitle(type: AlertType): MdNode {
  return {
    type: 'paragraph',
    data: { hName: 'div', hProperties: { className: ['markdown-alert-title'] } },
    children: [{ type: 'text', value: alertLabel(type) }],
  };
}

function transformBlockquote(node: MdNode, source?: string) {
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

function walk(node: MdNode, source?: string): void {
  if (node.type === 'blockquote') transformBlockquote(node, source);
  for (const child of node.children ?? []) walk(child, source);
}

/** remark plugin entry. Add to `remarkPlugins`. */
export function remarkAlerts() {
  return (tree: MdNode, file?: { toString(): string }): void => {
    walk(tree, file?.toString().replace(/^\uFEFF/, ''));
  };
}
