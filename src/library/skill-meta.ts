import { parseDocument } from 'yaml';

export function readSkillMeta(text: string): { name?: string; description?: string } {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!header) return {};
  const doc = parseDocument(header[1], { schema: 'failsafe' });
  if (doc.errors.length) return {};
  const scalar = (key: string) => {
    const value = doc.get(key);
    return typeof value === 'string' ? value.trim() || undefined : undefined;
  };
  const name = scalar('name');
  const description = scalar('description');
  return { ...(name && { name }), ...(description && { description }) };
}
