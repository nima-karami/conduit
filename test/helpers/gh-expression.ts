/** Contexts an expression reads, such as `{ needs: { verify: { result: 'success' } } }`. */
export type Contexts = Record<string, unknown>;

const TOKEN = /\s*(==|!=|&&|\|\||[!()]|'(?:[^']|'')*'|[\w-]+(?:\.[\w-]+)*)/y;

/**
 * Whether GitHub would run a job with this `if:`. It knows only what our workflows use, and throws on
 * anything else. `cancelled` is the run's state; without a status function every need must have passed.
 */
export function jobRuns(
  job: { if?: string; needs?: string | string[] },
  contexts: Contexts,
  { cancelled = false } = {},
): boolean {
  const source = (job.if ?? 'true').trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.trimEnd().length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`Cannot read "${source.slice(at)}"`);
    tokens.push(match[1]);
  }
  let next = 0;
  const take = (token: string) => tokens[next] === token && ++next > 0;
  const value = (): unknown => {
    if (take('!')) return !value();
    if (take('(')) {
      const inner = or();
      if (!take(')')) throw new Error(`Missing ) in "${source}"`);
      return inner;
    }
    const token = tokens[next++] ?? '';
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (take('(')) {
      if (!take(')') || (token !== 'cancelled' && token !== 'always'))
        throw new Error(`Unknown function ${token}`);
      return token === 'always' || cancelled;
    }
    if (token === 'true' || token === 'false') return token === 'true';
    let found: unknown = contexts;
    for (const key of token.split('.')) found = (found as Contexts | undefined)?.[key];
    return found ?? '';
  };
  const equality = (): unknown => {
    const left = value();
    if (take('==')) return left === value();
    if (take('!=')) return left !== value();
    return left;
  };
  const and = (): unknown => {
    let result = equality();
    while (take('&&')) {
      const right = equality();
      result = result && right;
    }
    return result;
  };
  function or(): unknown {
    let result = and();
    while (take('||')) {
      const right = and();
      result = result || right;
    }
    return result;
  }
  const result = Boolean(or());
  if (next !== tokens.length) throw new Error(`Cannot read "${tokens.slice(next).join(' ')}"`);
  if (/\b(?:always|cancelled)\(\)/.test(source)) return result;
  const needs = contexts.needs as Record<string, { result: string }>;
  return (
    result &&
    !cancelled &&
    [job.needs ?? []].flat().every((need) => needs[need].result === 'success')
  );
}
