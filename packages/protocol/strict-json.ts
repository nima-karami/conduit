export class JsonComplexityLimit extends Error {}

// Bound allocation before JSON.parse builds containers and their entries.
// Grammar and escapes are checked by JSON.parse immediately afterwards.
function checkStructure(input: string, remaining: number) {
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      for (i++; i < input.length && input[i] !== '"'; i++) if (input[i] === '\\') i++;
    } else if ((ch === '{' || ch === '[' || ch === ',') && --remaining < 0)
      throw new JsonComplexityLimit();
  }
}
export function parseStrictJson(
  input: string,
  limit = 1_048_576,
  structureLimit?: number,
): unknown {
  if (input.length > limit) throw new Error('JSON input is too large');
  if (structureLimit !== undefined) checkStructure(input, structureLimit);
  const parsed: unknown = JSON.parse(input);
  // JSON.parse checks the grammar. Only strings need further validation.
  if (!input.includes('"')) return parsed;
  const objects: (Set<string> | undefined)[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    if (ch === 123) objects.push(undefined);
    else if (ch === 125) objects.pop();
    else if (ch === 34) {
      const start = ++i;
      let escaped = false;
      while (input.charCodeAt(i) !== 34) {
        if (input.charCodeAt(i) === 92) {
          escaped = true;
          i++;
        }
        i++;
      }
      const value: string = escaped
        ? JSON.parse(input.slice(start - 1, i + 1))
        : input.slice(start, i);
      if (/\p{Surrogate}/u.test(value)) throw new Error('Invalid Unicode');
      while (input.charCodeAt(i + 1) <= 32) i++;
      if (input[i + 1] === ':') {
        const keys = objects[objects.length - 1] ?? new Set<string>();
        objects[objects.length - 1] = keys;
        if (keys.has(value)) throw new Error('Duplicate JSON key');
        keys.add(value);
      }
    }
  }
  return parsed;
}
