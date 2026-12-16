const ALERT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

const MARKER_RE = /^\[!(note|tip|important|warning|caution)\]/i;

/** The alert type named by a leading `[!TYPE]` marker, or null when absent/unknown. */
export function matchAlertType(text: string): AlertType | null {
  const m = MARKER_RE.exec(text);
  if (!m) return null;
  return m[1].toLowerCase() as AlertType;
}

export interface AlertMdNode {
  type: string;
  value?: unknown;
  children?: AlertMdNode[];
  position?: { start: { offset?: number } };
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

function blockquoteMarker(node: AlertMdNode, source?: string) {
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
  const restOfLine = literal.slice(marker.length).split(/\r?\n|\r/, 1)[0];
  const separator = /\S/.test(restOfLine) ? (/^[ \t]*/.exec(restOfLine)?.[0] ?? '') : null;
  return type ? { type, marker, separator, paragraph, first } : null;
}

export function blockquoteAlertType(node: AlertMdNode, source: string): AlertType | null {
  return blockquoteMarker(node, source)?.type ?? null;
}

export function takeBlockquoteAlert(node: AlertMdNode, source?: string) {
  const alert = blockquoteMarker(node, source);
  if (!alert) return null;
  const { paragraph, first, marker, separator, type } = alert;
  const children = paragraph.children;
  if (!children) return null;
  if (first.type === 'text' && typeof first.value === 'string') {
    const rest = first.value.slice(marker.length);
    first.value = separator === null ? rest.replace(/^\r?\n/, '') : rest.replace(/^[ \t]+/, '');
    if (first.value === '') children.shift();
  } else {
    // A matching shortcut definition must not consume a literal alert marker.
    children.shift();
    const body = children[0];
    if (body?.type === 'text' && typeof body.value === 'string') {
      body.value =
        separator === null ? body.value.replace(/^\r?\n/, '') : body.value.replace(/^[ \t]+/, '');
      if (body.value === '') children.shift();
    }
  }
  if (!children.length) node.children?.shift();
  return { type, marker, separator };
}
