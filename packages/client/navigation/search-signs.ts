/** What was typed into the search, read as signs and a term. See docs/specs/2026-12-26-ui-polish-and-search.md §8.1. */

export const SEARCH_KINDS = ['@', '/', '#', '$', '>'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface ParsedSearch {
  /** `~`: one machine only. */
  local: boolean;
  kind: SearchKind | '';
  /** The field's words, as typed. */
  typed: string;
  /** What is looked for. */
  term: string;
}

const isKind = (sign: string | undefined): sign is SearchKind =>
  SEARCH_KINDS.includes(sign as SearchKind);

export function parseSearch(query: string): ParsedSearch {
  const local = query.startsWith('~');
  const rest = local ? query.slice(1) : query;
  const kind = isKind(rest[0]) ? rest[0] : '';
  const typed = kind ? rest.slice(1) : rest;
  const escaped = !kind && typed[0] === '\\' && (typed[1] === '~' || isKind(typed[1]));
  return { local, kind, typed, term: (escaped ? typed.slice(1) : typed).trim() };
}

const signsOf = ({ local, kind }: ParsedSearch) => `${local ? '~' : ''}${kind}`;

/** The query after the field's words became `value`: a first character may be one more sign. */
export function typeInto(query: string, value: string): string {
  const was = parseSearch(query);
  const sign = !was.kind && (isKind(value[0]) || (!was.local && value[0] === '~'));
  return sign ? `${was.local ? '~' : ''}${value}` : `${signsOf(was)}${value}`;
}

/** Backspace on an empty field. */
export const removeSign = (query: string): string => signsOf(parseSearch(query)).slice(0, -1);
