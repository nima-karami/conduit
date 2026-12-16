/**
 * The top-level blocks of a markdown text as the rendered editor's top-level nodes see them, so a
 * save can copy every block the user did not touch byte for byte (spec 2026-12-16 §3; plan
 * docs/plans/2026-12-16-markdown-live-editing.plan.md, Contracts). The dialect is the viewer's:
 * remark-parse + gfm + frontmatter(yaml) + math with `singleDollarTextMath: false`.
 */
export type MdBlockKind = 'frontmatter' | 'prose' | 'list' | 'code' | 'diagram' | 'math' | 'raw';

/** One top-level item of a list block; offsets are into the whole text. */
export interface MdItem {
  start: number;
  end: number;
  source: string;
}

export interface MdBlock {
  index: number;
  kind: MdBlockKind;
  lang: string | null;
  /** Offsets into the WHOLE text, frontmatter included. */
  start: number;
  end: number;
  source: string;
  /** Kind `list` only. */
  items: MdItem[] | null;
  /** Kind `list` only; false otherwise. */
  ordered: boolean;
}

export function splitMarkdown(_text: string): MdBlock[] {
  throw new Error('not built: splitMarkdown (plan Slice 1, Task 1.1)');
}
