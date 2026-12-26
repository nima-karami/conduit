import { Code, Eye, ListTree } from 'lucide-react';
import type { AnchorHTMLAttributes, ImgHTMLAttributes, ReactNode } from 'react';
import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import { pushToast } from '../overlays/toast-store';
import { focusWithoutRing } from '../shell/dashboard-pointer-focus';
import { remarkMathPlugin } from './md-math';
import '../appearance/hljs-theme.css';
import 'katex/dist/katex.min.css';
import { canonicalPath } from '@conduit/workspace/canonical-path';
import type { FileContentDTO } from '@conduit/workspace/protocol';
import { openLink } from '../bridge';
import { ContextMenu, type MenuItem, type MenuState } from '../components/context-menu';
import { EmptyState } from '../components/empty-state';
import { isMermaidCodeBlock, MermaidDiagram } from '../diagrams/mermaid-diagram';
import { CodeViewer } from '../editor/code-viewer';
import type { OpenMode } from '../editor/docs';
import { tabStateKey, useEditorGroup } from '../editor/editor-group-context';
import { ensureFileModel } from '../editor/file-model';
import { fileSaves, useFileSaveStatus } from '../editor/file-saves';
import { registerFocusTarget, useFocusTargetRef } from '../editor/focus-targets';
import { readOnlyState } from '../editor/read-only-doc';
import { hasReveal, subscribeReveal, takeReveal } from '../editor/reveals';
import { SaveConflictBanner } from '../editor/save-conflict-banner';
import { IconCheck, IconCopy, IconDoc } from '../icons';
import { middleClickProps } from '../middle-click';
import { registerSelection } from '../selection-registry';
import { makeDebouncedFlush } from '../use-debounced-flush';
import {
  clampScrollTop,
  getViewState,
  setViewState,
  sourceViewStateId,
  VIEW_STATE_DEBOUNCE_MS,
} from '../view-state-store';
import { type MarkdownBuffer, openMarkdownBuffer } from './markdown-buffer';
import { MarkdownEditor, type MarkdownEditorHandle } from './markdown-editor';
import { MarkdownImage } from './markdown-image';
import { buildMarkdownMenuItems } from './markdown-menu';
import { MARKDOWN_SAFETY_PLUGINS } from './markdown-safety';
import { MarkdownToc } from './markdown-toc';
import { remarkAlerts } from './md-alerts';
import { MD_EDIT_COPY } from './md-edit-copy';
import { MdFindController, type MdMatch } from './md-find';
import { MdFindBar } from './md-find-bar';
import { remarkFrontmatterCard } from './md-frontmatter';
import { resolveMdLink } from './md-links';
import { findBlockForLine, rehypeHeadingIds, rehypeSourceLine } from './md-reveal';
import { buildTocEntries, type HeadingInfo, pickActiveIndex, TOC_MIN_HEADINGS } from './md-toc';

// Hoisted to module scope so the unified pipeline isn't handed fresh array identities on every
// render — a new plugin-list reference re-parses/re-sanitizes/re-highlights the whole doc (the
// same reason markdownComponents is memoized below). All plugins + the schema are static.
const REMARK_PLUGINS: React.ComponentProps<typeof ReactMarkdown>['remarkPlugins'] = [
  remarkFrontmatter,
  remarkGfm,
  remarkMathPlugin,
  remarkAlerts,
  remarkFrontmatterCard,
];
// rehypeRaw parses embedded HTML into the tree; rehypeSanitize then strips anything dangerous
// BEFORE our trusted plugins (highlight/katex/ids) enrich it, so their output is never
// re-sanitized. See md-sanitize.ts for the schema.
const REHYPE_PLUGINS: React.ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  ...MARKDOWN_SAFETY_PLUGINS,
  rehypeHeadingIds,
  rehypeSourceLine,
  rehypeHighlight,
  rehypeKatex,
];

type MarkdownFileOpener = (path: string, mode?: OpenMode) => void;

export function openMarkdownHref(
  href: string | undefined,
  docPath: string,
  opener: MarkdownFileOpener | undefined,
  event: { button: number; preventDefault(): void },
): void {
  event.preventDefault();
  const result = resolveMdLink(href, docPath);
  const middle = event.button === 1;
  const scrollToFragment = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  switch (result.kind) {
    case 'anchor':
      if (!middle && result.fragment) scrollToFragment(result.fragment);
      break;
    case 'relative-file':
    case 'absolute-file': {
      if (!result.resolvedPath || !opener) return;
      if (middle) {
        opener(result.resolvedPath, 'background');
      } else {
        opener(result.resolvedPath);
        const fragment = result.fragment;
        if (fragment) setTimeout(() => scrollToFragment(fragment), 200);
      }
      break;
    }
    case 'external':
      if (href && !openLink(href)) window.open(href, '_blank', 'noopener,noreferrer');
      break;
    case 'other':
      break;
  }
}

/**
 * Handles all link kinds in the rendered markdown view (anchor, relative/absolute
 * file, external, other). Navigation away from the webview is ALWAYS prevented.
 */
function MarkdownLink({
  href,
  children,
  docPath,
  onOpenFile,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  docPath: string;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
}) {
  // Sanitize keeps `href` only for web schemes, so a local-file target (`file:///c:/…`, or
  // `C:/…` whose drive letter parses as a scheme) arrives only in the attribute
  // rehypePreserveLinkTarget stashed for us. Prefer it; fall back to href for ordinary links.
  const target = (rest as Record<string, unknown>)['data-md-href'];
  const rawHref = typeof target === 'string' && target !== '' ? target : href;
  const result = useMemo(() => resolveMdLink(rawHref, docPath), [rawHref, docPath]);

  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) =>
    openMarkdownHref(rawHref, docPath, onOpenFile, event);
  // File links omit href (avoids the browser's default underline; we style via CSS).
  const isUnsupported = result.kind === 'other';
  const isFile = result.kind === 'relative-file' || result.kind === 'absolute-file';

  return (
    <a
      {...rest}
      href={isFile ? undefined : (rawHref ?? '')}
      title={isUnsupported ? 'Unsupported link type' : rest.title}
      style={{ cursor: isUnsupported ? 'default' : 'pointer', ...rest.style }}
      onClick={handleClick}
      {...middleClickProps(null)}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.stopPropagation();
        handleClick(event);
      }}
      rel={result.kind === 'external' ? 'noreferrer' : undefined}
    >
      {children}
    </a>
  );
}

function CodeBlockCopyButton({ pre }: { pre: HTMLPreElement }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      const text = pre.textContent || '';
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (!navigator.clipboard) {
    return null;
  }

  return (
    <button
      className={`iconbtn iconbtn--sm markdown-code-copy-btn${copied ? ' copied' : ''}`}
      onClick={handleCopy}
      type="button"
      aria-label="Copy code block"
      title={copied ? 'Copied' : 'Copy'}
    >
      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
    </button>
  );
}

function CodeBlockWrapper({ children }: { children: ReactNode }) {
  const [pre, setPre] = useState<HTMLPreElement | null>(null);

  return (
    <div
      ref={(el) => {
        if (el && !pre) {
          const preEl = el.querySelector('pre');
          if (preEl) setPre(preEl);
        }
      }}
      style={{ position: 'relative' }}
    >
      {pre && <CodeBlockCopyButton pre={pre} />}
      {children}
    </div>
  );
}

/** Serialize the current selection's DOM fragment to an HTML string. */
function selectionToHtml(sel: Selection): string {
  const holder = document.createElement('div');
  for (let i = 0; i < sel.rangeCount; i++) {
    holder.appendChild(sel.getRangeAt(i).cloneContents());
  }
  return holder.innerHTML;
}

async function readClipboard(): Promise<{ text: string; html: string }> {
  const items = await navigator.clipboard.read();
  const of = async (type: string) => {
    const item = items.find(({ types }) => types.includes(type));
    return item ? (await item.getType(type)).text() : '';
  };
  return { text: await of('text/plain'), html: await of('text/html') };
}

/**
 * Copy the selection as BOTH text/html and text/plain (like native Ctrl+C) so pasting
 * into a rich editor keeps the rendered formatting. Falls back to plain text where
 * `clipboard.write`/ClipboardItem is unavailable.
 */
async function copyRichSelection(): Promise<boolean> {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return true;
  const text = sel.toString();
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      const html = selectionToHtml(sel);
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
  } catch {
    // Rich copy is best-effort; the plain-text fallback below is the one that must report.
  }
  // Both clipboard APIs are focus-gated and reject when the document isn't focused. Swallowing
  // that made a failed copy indistinguishable from a successful one — the user pressed Copy,
  // nothing said otherwise, and the clipboard still held whatever it held before.
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function HeadingAnchor({ id }: { id: string }) {
  // The visible "#" is a CSS ::before pseudo-element, not a text node, so Select All /
  // copy never picks it up. The anchor stays empty; aria-label carries the name.
  return (
    <a
      className="markdown-heading-anchor"
      href={`#${id}`}
      aria-label={`Link to ${id}`}
      tabIndex={0}
    />
  );
}

function createHeadingComponent(Tag: 'h1' | 'h2' | 'h3' | 'h4') {
  // `id` is stamped on the heading by rehypeHeadingIds (stable across re-renders) and
  // arrives here as a prop; the anchor reuses it. Omit the anchor for an id-less
  // heading (empty text).
  return function HeadingComponent({
    id,
    children,
    ...rest
  }: {
    id?: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) {
    return React.createElement(
      Tag,
      { id, ...rest },
      id ? <HeadingAnchor id={id} /> : null,
      children,
    );
  };
}

/**
 * react-markdown `a` override bound to the doc path and file opener. A named factory so
 * the call site stays typed without an `as any`.
 */
function makeMarkdownLink(
  docPath: string,
  onOpenFile: ((path: string, mode?: OpenMode) => void) | undefined,
): NonNullable<Components['a']> {
  return function BoundMarkdownLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
    return <MarkdownLink {...props} docPath={docPath} onOpenFile={onOpenFile} />;
  };
}

// react-markdown `img` override bound to the doc path (mirrors makeMarkdownLink).
// biome-ignore lint/suspicious/noExplicitAny: react-markdown's Components type is strict
function makeMarkdownImage(docPath: string): any {
  return function BoundMarkdownImage(props: ImgHTMLAttributes<HTMLImageElement>) {
    return <MarkdownImage {...props} docPath={docPath} />;
  };
}

function createMarkdownComponents(
  docPath: string,
  onOpenFile: ((path: string, mode?: OpenMode) => void) | undefined,
): Components {
  return {
    a: makeMarkdownLink(docPath, onOpenFile),
    img: makeMarkdownImage(docPath),
    pre: ({ children, ...props }) => (
      <CodeBlockWrapper>
        <pre {...props}>{children}</pre>
      </CodeBlockWrapper>
    ),
    // Mermaid fences render as a diagram; all other languages pass through to rehype-highlight.
    // biome-ignore lint/suspicious/noExplicitAny: react-markdown's Components type is strict
    code: ({ className, children, ...props }: any) => {
      if (isMermaidCodeBlock(className)) {
        const source = String(children ?? '').replace(/\n$/, '');
        return <MermaidDiagram source={source} />;
      }
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    },
    // biome-ignore lint/suspicious/noExplicitAny: react-markdown's Components type is strict
    h1: createHeadingComponent('h1') as any,
    // biome-ignore lint/suspicious/noExplicitAny: react-markdown's Components type is strict
    h2: createHeadingComponent('h2') as any,
    // biome-ignore lint/suspicious/noExplicitAny: react-markdown's Components type is strict
    h3: createHeadingComponent('h3') as any,
    // biome-ignore lint/suspicious/noExplicitAny: react-markdown's Components type is strict
    h4: createHeadingComponent('h4') as any,
  };
}

// Duration (ms) the flash highlight stays visible. Must match CSS animation length.
const FLASH_DURATION_MS = 1200;

/** Flash class applied to the target block element and removed after the animation. */
const FLASH_CLASS = 'markdown__block--flash';

/**
 * Scroll the rendered markdown to the target line for a staged reveal: find the nearest
 * block via `data-source-line`, center it, and flash it.
 */
function revealLineInMarkdown(
  container: HTMLElement,
  targetLine: number,
  editor: MarkdownEditorHandle | null,
): void {
  const target = editor
    ? editor.elementForLine(targetLine)
    : findRenderedBlock(container, targetLine);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.add(FLASH_CLASS);
  setTimeout(() => target.classList.remove(FLASH_CLASS), FLASH_DURATION_MS);
}

function findRenderedBlock(container: HTMLElement, targetLine: number): HTMLElement | null {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-source-line]'));
  if (nodes.length === 0) return null;

  const blocks = nodes.map((el) => ({
    sourceLine: Number(el.getAttribute('data-source-line')),
  }));

  const idx = findBlockForLine(blocks, targetLine);
  return nodes[idx] ?? null;
}

// ── In-document find (spec 2026-07-01-markdown-search) ─────────────────────────
// CSS Custom Highlight keys are shared across markdown viewers (D2 fallback): static CSS
// (::highlight(md-find*)) can't key per instance without dynamic <style> injection, so only
// the viewer with an open find populates them and each clears only the highlights it actually
// painted (findPaintedRef) — an idle mount never wipes an active find in another viewer.
const HL_ALL = 'md-find';
const HL_CURRENT = 'md-find-current';

interface FlatSegment {
  node: Text;
  start: number;
}

interface FlatIndex {
  text: string;
  segments: FlatSegment[];
}

const findApiAvailable = (): boolean =>
  typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight !== 'undefined';

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Flatten the rendered container's text into one string plus a node↔offset segment table,
 * skipping subtrees whose text must not match (spec §12, D3): mermaid `svg`, `.katex`
 * (duplicated MathML annotation text), the code Copy button, and `script`/`style`.
 */
function buildFlatIndex(root: HTMLElement): FlatIndex {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('svg, .katex, .markdown-code-copy-btn, script, style')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const segments: FlatSegment[] = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = node.nodeValue ?? '';
    if (data.length === 0) continue;
    segments.push({ node: node as Text, start: text.length });
    text += data;
  }
  return { text, segments };
}

/**
 * Resolve a flat offset to a (text node, local offset). For an exclusive end offset probe
 * `offset - 1`, so a match ending on a node boundary lands in the node it actually ends in.
 */
function locateOffset(
  segments: FlatSegment[],
  offset: number,
  isEnd: boolean,
): { node: Text; offset: number } {
  const probe = isEnd ? offset - 1 : offset;
  let lo = 0;
  let hi = segments.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].start <= probe) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return { node: segments[found].node, offset: offset - segments[found].start };
}

/** Map a flat-offset match to a DOM Range; start/end may live in different text nodes. */
function rangeForMatch(segments: FlatSegment[], match: MdMatch): Range {
  const start = locateOffset(segments, match.start, false);
  const end = locateOffset(segments, match.end, true);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

export function MarkdownViewer({
  doc,
  viewStateId,
  onOpenFile,
}: {
  doc: FileContentDTO;
  viewStateId?: string;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
}) {
  const group = useEditorGroup();
  const vsId = viewStateId ?? `file:${doc.path}`;
  const [source, setSource] = useState(false);
  // Route the file-opener through a ref so a new `onOpenFile` identity (it changes on
  // every session add/switch in the parent) doesn't rebuild markdownComponents and
  // force a full ReactMarkdown re-parse. The wrapper is stable; components depend only
  // on doc.path.
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const openFileStable = useCallback(
    (path: string, mode?: OpenMode) => onOpenFileRef.current?.(path, mode),
    [],
  );
  const markdownComponents = useMemo(
    () => createMarkdownComponents(doc.path, openFileStable),
    [doc.path, openFileStable],
  );
  const editing =
    !source && !doc.binary && /\.md$/i.test(doc.path) && doc.readOnlyReason !== 'remote';
  const lock = editing ? readOnlyState(doc) : null;
  const editable = editing && lock === null;
  const readOnlyNoteId = useId();
  const saveStatus = useFileSaveStatus(editing ? doc.path : null);
  const baseName = doc.path.split(/[\\/]/).pop() || doc.path;
  const editor = useRef<MarkdownEditorHandle>(null);
  const editorDom = useRef<HTMLElement | null>(null);
  const mdRef = useRef<HTMLDivElement>(null);
  const mdFocusRef = useFocusTargetRef(editing ? undefined : vsId, mdRef);
  const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
  const [revision, setRevision] = useState(0);
  const [editorText, setEditorText] = useState('');
  const [boundPath, setBoundPath] = useState<string | null>(null);
  const [diskAnnouncement, setDiskAnnouncement] = useState(0);
  const [refused, setRefused] = useState<{ reason: string; blockText: string } | null>(null);
  const binding = useRef<{
    path: string;
    model: ReturnType<typeof ensureFileModel>;
    buffer: MarkdownBuffer;
    dispose(): void;
    cancelReload(): boolean;
  } | null>(null);

  useLayoutEffect(() => {
    if (!editing) return;
    return () => {
      const current = binding.current;
      if (current?.path !== doc.path) return;
      current.buffer.trigger('viewLeave');
      current.dispose();
      binding.current = null;
      editorDom.current = null;
    };
  }, [editing, doc.path]);

  useLayoutEffect(() => {
    if (!editing) {
      setBoundPath(null);
      return;
    }
    const model = ensureFileModel(doc);
    const existing = binding.current;
    if (existing?.model === model && existing.path === doc.path) {
      existing.buffer.sync(doc);
      return;
    }
    existing?.dispose();
    const buffer = openMarkdownBuffer(doc, model);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastReload = -Infinity;
    const cancelReload = () => {
      if (timer === undefined) return false;
      clearTimeout(timer);
      timer = undefined;
      return true;
    };
    const reload = (text: string) => {
      cancelReload();
      lastReload = performance.now();
      setEditorText(text);
      setRefused(null);
      setDiskAnnouncement((revision) => revision + 1);
    };
    const unsubscribe = buffer.onExternal((text) => {
      const focused = editorDom.current?.contains(document.activeElement);
      const remaining = 1000 - (performance.now() - lastReload);
      if (!focused || fileSaves.getStatus(doc.path)?.phase !== 'clean' || remaining <= 0) {
        reload(text);
      } else if (timer === undefined) {
        timer = setTimeout(() => reload(buffer.text()), remaining);
      }
    });
    binding.current = {
      path: doc.path,
      model,
      buffer,
      cancelReload,
      dispose() {
        cancelReload();
        unsubscribe();
        buffer.dispose();
      },
    };
    setBoundPath(doc.path);
    setEditorText(buffer.text());
    setDiskAnnouncement(0);
    setRefused(null);
  }, [doc, editing]);

  const onEditorText = useCallback((next: string) => {
    const current = binding.current;
    if (!current) return;
    // A keystroke during a deferred reload still belongs to the old page.
    if (current.cancelReload()) fileSaves.markConflict(current.path, 'changed');
    current.buffer.apply(next);
    setEditorText(next);
    setRefused(null);
    setDiskAnnouncement(0);
  }, []);

  const onEditorRefused = useCallback((reason: string, blockText: string) => {
    setRefused({ reason, blockText });
  }, []);

  const onEditorChanged = useCallback(() => {
    const root = editor.current?.contentDom() ?? null;
    editorDom.current = root;
    setContentRoot(root);
    setRevision((n) => n + 1);
  }, []);

  useLayoutEffect(() => {
    if (!editing || !contentRoot) return;
    contentRoot.setAttribute('role', 'textbox');
    contentRoot.setAttribute('aria-multiline', 'true');
    contentRoot.setAttribute('aria-label', baseName);
    contentRoot.setAttribute('aria-readonly', String(lock !== null));
    if (lock) {
      contentRoot.setAttribute('aria-describedby', readOnlyNoteId);
      contentRoot.tabIndex = -1;
    } else {
      contentRoot.removeAttribute('aria-describedby');
      contentRoot.removeAttribute('tabindex');
    }
  }, [baseName, contentRoot, editing, lock, readOnlyNoteId]);

  useLayoutEffect(() => {
    // Keep a split-pane focus request pending until the async editor can receive it.
    if (!editing || !contentRoot?.isConnected) return;
    return registerFocusTarget(vsId, contentRoot);
  }, [contentRoot, editing, vsId]);

  const onEditorLink = useCallback(
    (href: string, event: MouseEvent) => openMarkdownHref(href, doc.path, openFileStable, event),
    [doc.path, openFileStable],
  );
  const getMarkdownRoot = useCallback(() => editorDom.current ?? mdRef.current, []);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [tocEntries, setTocEntries] = useState<ReturnType<typeof buildTocEntries>>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // An explicit outline click wins over scroll-spy: while pinned, scroll-spy yields, so the
  // jump's smooth-scroll doesn't repaint the active entry as it animates, and a click on one
  // of several short trailing sections (which share a bottomed-out scroll position scroll-spy
  // can't tell apart) sticks. Released on the next genuine user scroll; cleared on a doc
  // change. The passive case — wheeling to the bottom with no pin — is handled by
  // pickActiveIndex's bottom-snap, not here.
  const pinnedIdRef = useRef<string | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [tocCollapsed, setTocCollapsed] = useState<Set<string>>(new Set());
  const toggleTocCollapsed = useCallback((id: string) => {
    setTocCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const lastFindQuery = useRef('');
  const [findStats, setFindStats] = useState({ ordinal: 0, count: 0 });
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const findController = useRef(new MdFindController());
  const findIndexRef = useRef<FlatIndex | null>(null);
  const findIndexContentRef = useRef<{ content: string; revision: number } | null>(null);
  const findRangesRef = useRef<Range[]>([]);
  const findPaintedRef = useRef(false);

  const clearFindHighlights = useCallback(() => {
    if (!findPaintedRef.current || !findApiAvailable()) return;
    CSS.highlights.delete(HL_ALL);
    CSS.highlights.delete(HL_CURRENT);
    findPaintedRef.current = false;
    findRangesRef.current = [];
  }, []);

  const paintCurrentMatch = useCallback((scroll: boolean) => {
    if (!findApiAvailable()) return;
    const ord = findController.current.activeOrdinal;
    if (ord === 0) {
      CSS.highlights.delete(HL_CURRENT);
      return;
    }
    const range = findRangesRef.current[ord - 1];
    CSS.highlights.set(HL_CURRENT, new Highlight(range));
    if (!scroll) return;
    range.startContainer.parentElement?.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'center',
    });
  }, []);

  const runFindQuery = useCallback(
    (query: string) => {
      const el = getMarkdownRoot();
      if (!el) return;
      const queryChanged = lastFindQuery.current !== query;
      lastFindQuery.current = query;
      if (!findApiAvailable() || query.trim().length === 0) {
        findController.current.search('', '');
        clearFindHighlights();
        setFindStats({ ordinal: 0, count: 0 });
        return;
      }
      // Rebuild the flattened index only when the rendered content changed, not per keystroke.
      if (
        !findIndexRef.current ||
        findIndexContentRef.current?.content !== doc.content ||
        findIndexContentRef.current.revision !== revision
      ) {
        findIndexRef.current = buildFlatIndex(el);
        findIndexContentRef.current = { content: doc.content, revision };
      }
      const index = findIndexRef.current;
      const matches = findController.current.search(index.text, query);
      clearFindHighlights();
      if (matches.length > 0) {
        const ranges = matches.map((m) => rangeForMatch(index.segments, m));
        findRangesRef.current = ranges;
        CSS.highlights.set(HL_ALL, new Highlight(...ranges));
        findPaintedRef.current = true;
        paintCurrentMatch(queryChanged);
      }
      setFindStats({
        ordinal: findController.current.activeOrdinal,
        count: findController.current.count,
      });
    },
    [doc.content, revision, clearFindHighlights, paintCurrentMatch, getMarkdownRoot],
  );

  const findStep = useCallback(
    (dir: 'next' | 'prev') => {
      if (findController.current.count === 0) return;
      if (dir === 'next') findController.current.next();
      else findController.current.prev();
      paintCurrentMatch(true);
      setFindStats({
        ordinal: findController.current.activeOrdinal,
        count: findController.current.count,
      });
    },
    [paintCurrentMatch],
  );

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    lastFindQuery.current = '';
    setFindStats({ ordinal: 0, count: 0 });
    findController.current.search('', '');
    clearFindHighlights();
    const root = getMarkdownRoot();
    if (root) focusWithoutRing(root);
  }, [clearFindHighlights, getMarkdownRoot]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the heading DOM can change without replacing the root
  useEffect(() => {
    const container = getMarkdownRoot();
    // Rebuilding the outline invalidates any collapse state keyed by the old headings.
    if (source || !container) {
      setTocCollapsed(new Set());
      setTocEntries([]);
      setActiveId(null);
      return;
    }
    pinnedIdRef.current = null;
    const raf = requestAnimationFrame(() => {
      const els = Array.from(container.querySelectorAll<HTMLElement>('h1, h2, h3, h4'));
      const headings: HeadingInfo[] = els
        .filter((el) => el.id)
        .map((el) => ({ level: Number(el.tagName[1]), id: el.id, text: el.textContent ?? '' }));
      const entries = buildTocEntries(headings);
      setTocEntries(entries);
      setTocCollapsed((collapsed) => {
        const ids = new Set(entries.map(({ id }) => id));
        return new Set([...collapsed].filter((id) => ids.has(id)));
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [doc.content, revision, source, getMarkdownRoot]);

  // Scroll-spy: highlight the entry for the section at the top of the viewport.
  useEffect(() => {
    const container = getMarkdownRoot();
    if (source || tocEntries.length === 0 || !container) return;
    // Resolve the heading elements once per heading set (not per scroll frame); their
    // rects are still read live each frame so async layout shifts stay correct.
    const headings = new Map(
      Array.from(
        container.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id]'),
        (el) => [el.id, el],
      ),
    );
    const els = tocEntries.map((e) => headings.get(e.id));
    let raf = 0;
    const update = () => {
      raf = 0;
      if (pinnedIdRef.current !== null) return;
      const cTop = container.getBoundingClientRect().top;
      const tops = els.map((el) =>
        el ? el.getBoundingClientRect().top - cTop + container.scrollTop : Number.POSITIVE_INFINITY,
      );
      // If no heading resolved (all Infinity) don't fall back to highlighting the
      // first — that would mask a genuine "nothing found" as a plausible-but-wrong
      // active entry.
      if (tops.every((t) => !Number.isFinite(t))) {
        setActiveId(null);
        return;
      }
      const idx = pickActiveIndex(
        tops,
        container.scrollTop,
        80,
        container.scrollHeight,
        container.clientHeight,
      );
      setActiveId(idx >= 0 ? tocEntries[idx].id : null);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    // A real scroll gesture (wheel/touch/scroll-key) releases a click-pin so scroll-spy
    // resumes; the programmatic smooth-scroll from a jump fires none of these.
    const releasePin = () => {
      if (pinnedIdRef.current === null) return;
      pinnedIdRef.current = null;
      if (!raf) raf = requestAnimationFrame(update);
    };
    const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    const onKeyDown = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.has(e.key)) releasePin();
    };
    update();
    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('wheel', releasePin, { passive: true });
    container.addEventListener('touchstart', releasePin, { passive: true });
    container.addEventListener('keydown', onKeyDown);
    return () => {
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('wheel', releasePin);
      container.removeEventListener('touchstart', releasePin);
      container.removeEventListener('keydown', onKeyDown);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [tocEntries, source, getMarkdownRoot]);

  const jumpToHeading = useCallback(
    (id: string) => {
      pinnedIdRef.current = id;
      setActiveId(id);
      getMarkdownRoot()
        ?.querySelector(`#${CSS.escape(id)}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [getMarkdownRoot],
  );

  const tocAvailable = tocEntries.length >= TOC_MIN_HEADINGS;

  // A staged reveal can arrive before the editor's DOM is created.
  useEffect(() => {
    if (editing && !contentRoot) return;
    const id = setTimeout(() => {
      const container = editing ? contentRoot : getMarkdownRoot();
      if (!container?.isConnected) return;
      const pos = takeReveal(doc.path, group);
      if (!pos) return;
      revealLineInMarkdown(container, pos.line, editing ? editor.current : null);
    }, 50);
    return () => clearTimeout(id);
  }, [doc.path, group, editing, contentRoot, getMarkdownRoot]);

  // D7 — live reveal for an already-mounted viewer (file is already the open tab).
  // Same seam CodeViewer uses for its already-mounted case.
  useEffect(() => {
    return subscribeReveal((path) => {
      const container = getMarkdownRoot();
      if (!container || (editing && !editorDom.current)) return;
      if (path !== canonicalPath(doc.path)) return;
      // take() so CodeViewer doesn't also consume the same reveal.
      const pos = takeReveal(doc.path, group);
      if (!pos) return;
      revealLineInMarkdown(container, pos.line, editing ? editor.current : null);
    });
  }, [doc.path, group, editing, getMarkdownRoot]);

  // Per-tab scroll memory (spec 2026-06-30). Restore the rendered scroller pre-paint unless an
  // explicit reveal is staged (reveal wins, §3). Reset the guard when toggling to source so a
  // return to rendered restores again. The window's own reveal effects consume the reveal.
  const restoredPathRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = editing ? contentRoot : getMarkdownRoot();
    if (source || !el?.isConnected) {
      restoredPathRef.current = null;
      return;
    }
    if (restoredPathRef.current === doc.path) return;
    restoredPathRef.current = doc.path;
    if (hasReveal(doc.path, group)) return;
    const saved = getViewState(vsId);
    if (saved?.kind === 'scroll') {
      el.scrollTop = clampScrollTop(saved.top, el.scrollHeight, el.clientHeight);
    }
  }, [doc.path, source, group, vsId, editing, contentRoot, getMarkdownRoot]);

  // Capture scroll (debounced) + a synchronous final capture when the rendered scroller unmounts
  // (tab switch / source toggle), so a fast switch never loses the last position (D5). The final
  // capture reads `last` (updated live on scroll), not the DOM — on unmount the element is already
  // detached and would report scrollTop 0, clobbering the saved offset. `last` is seeded from the
  // restored position so a no-scroll switch re-saves the same value (idempotent).
  useEffect(() => {
    const el = editing ? contentRoot : getMarkdownRoot();
    if (source || !el?.isConnected) return;
    const id = vsId;
    const last = { top: el.scrollTop };
    const capture = () => setViewState(id, { kind: 'scroll', top: last.top });
    const debounced = makeDebouncedFlush(capture, VIEW_STATE_DEBOUNCE_MS);
    const onScroll = () => {
      last.top = el.scrollTop;
      debounced.schedule();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      debounced.cancel();
      capture();
    };
  }, [source, vsId, editing, contentRoot, getMarkdownRoot]);

  // Seed global search (Mod+Shift+F) from a selection here. Scoped to this viewer's root: a
  // text selection leaves document.activeElement on <body>, so the anchor is the only thing
  // that says whose selection it is. Source view yields — the CodeViewer it mounts claims the
  // same doc path.
  useEffect(() => {
    if (source) return;
    return registerSelection(
      doc.path,
      {
        getSelectedText: () => {
          const el = getMarkdownRoot();
          const sel = window.getSelection();
          const anchor = sel?.anchorNode ?? null;
          if (!el || !sel || !anchor || !el.contains(anchor)) return '';
          return sel.toString();
        },
      },
      group,
    );
  }, [doc.path, source, group, getMarkdownRoot]);

  // Select only the rendered markdown's contents, not the whole document.
  const selectAllContents = useCallback(() => {
    const el = getMarkdownRoot();
    const sel = window.getSelection();
    if (!el || !sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    // Just after a click the editor writes its own selection back, which would undo this one.
    editor.current?.selectAll();
  }, [getMarkdownRoot]);

  // Scope Ctrl/Cmd+A to the rendered view (capture phase beats the browser default), but
  // only when this viewer owns the interaction — focus/selection inside it, or nothing
  // focused — so a focused terminal/input keeps its own Select All.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (editable || !mod || (e.key !== 'a' && e.key !== 'A')) return;
      const el = getMarkdownRoot();
      if (!el) return;
      const active = document.activeElement;
      const anchor = window.getSelection()?.anchorNode ?? null;
      const owns =
        (active && (active === mdRef.current || el.contains(active))) ||
        (anchor && el.contains(anchor)) ||
        active === null ||
        active === document.body;
      if (!owns) return;
      e.preventDefault();
      e.stopPropagation();
      selectAllContents();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [selectAllContents, editable, getMarkdownRoot]);

  // Scope Ctrl/Cmd+F to the rendered view the same way Ctrl+A is (document-capture +
  // owns-check, spec §12 D1): act only when focus/selection is inside this viewer, or
  // nothing meaningful is focused. When the check fails, do nothing and don't
  // preventDefault, so a focused terminal's own Ctrl+F still fires. Source view uses
  // Monaco's own find, so this yields there.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || (e.key !== 'f' && e.key !== 'F') || source) return;
      const el = getMarkdownRoot();
      if (!el) return;
      const viewerRoot = el.closest('.viewer');
      const active = document.activeElement;
      const anchor = window.getSelection()?.anchorNode ?? null;
      const owns =
        (active && viewerRoot?.contains(active)) ||
        (anchor && el.contains(anchor)) ||
        active === null ||
        active === document.body;
      if (!owns) return;
      e.preventDefault();
      e.stopPropagation();
      setFindOpen(true);
      setFindFocusNonce((n) => n + 1);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [source, getMarkdownRoot]);

  // Recompute matches when the query changes (debounced) or the rendered content updates
  // while the bar is open (live re-render → rebuild index + re-run, spec §4).
  useEffect(() => {
    if (!findOpen) return;
    const id = setTimeout(() => runFindQuery(findQuery), 120);
    return () => clearTimeout(id);
  }, [findOpen, findQuery, runFindQuery]);

  // The global CSS-highlight registry must never outlive the ranges that back it: reset find
  // and clear highlights on doc switch / source toggle, and on unmount (spec §12 lifecycle).
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the doc or view changes
  useEffect(() => {
    setFindOpen(false);
    setFindQuery('');
    lastFindQuery.current = '';
    setFindStats({ ordinal: 0, count: 0 });
    findController.current.search('', '');
    findIndexRef.current = null;
    findIndexContentRef.current = null;
    clearFindHighlights();
  }, [doc.path, source, clearFindHighlights]);

  useEffect(() => {
    return () => clearFindHighlights();
  }, [clearFindHighlights]);

  const openMarkdownMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    const selection = window.getSelection();
    const root = getMarkdownRoot();
    const hasSelection =
      !!selection &&
      !selection.isCollapsed &&
      root?.contains(selection.anchorNode) === true &&
      root.contains(selection.focusNode);
    const items: MenuItem[] = buildMarkdownMenuItems({
      hasSelection,
      editable: editing && !lock,
    }).map((spec) => ({
      label: spec.label,
      icon: spec.action === 'copy' ? <IconCopy size={14} /> : undefined,
      disabled: spec.disabled,
      separatorBefore: spec.separatorBefore,
      onClick: () => {
        switch (spec.action) {
          case 'copy':
            void copyRichSelection().then((ok) => {
              if (!ok) pushToast({ message: MD_EDIT_COPY.copyFailed, variant: 'error' });
            });
            break;
          case 'cut':
            editor.current?.focus();
            if (!document.execCommand('cut')) {
              pushToast({ message: MD_EDIT_COPY.cutFailed, variant: 'error' });
            }
            break;
          case 'paste': {
            const handle = editor.current;
            void readClipboard().then(
              ({ text, html }) => {
                if (!handle || editor.current !== handle) return;
                handle.focus();
                handle.paste(text, html);
              },
              () => pushToast({ message: MD_EDIT_COPY.pasteFailed, variant: 'error' }),
            );
            break;
          }
          case 'pastePlain': {
            const handle = editor.current;
            void navigator.clipboard.readText().then(
              (text) => {
                if (!handle || editor.current !== handle) return;
                handle.focus();
                if (text && !document.execCommand('insertText', false, text)) {
                  pushToast({ message: MD_EDIT_COPY.pasteFailed, variant: 'error' });
                }
              },
              () => pushToast({ message: MD_EDIT_COPY.pasteFailed, variant: 'error' }),
            );
            break;
          }
          case 'selectAll':
            editor.current?.focus();
            selectAllContents();
            break;
        }
      },
    }));
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  if (source) {
    return (
      // Source view IS code, so it re-inks itself out of the document page DocView put it on.
      <div className="viewer">
        <div className="viewer__controls">
          <button
            type="button"
            className="iconbtn iconbtn--sm viewer__toggle"
            aria-label="View rendered"
            title="View rendered"
            onClick={() => setSource(false)}
          >
            <Eye size={14} />
          </button>
        </div>
        <CodeViewer
          doc={doc}
          viewStateId={tabStateKey(sourceViewStateId('markdown', doc.path), group)}
          focusKey={vsId}
        />
      </div>
    );
  }

  return (
    <div
      className="viewer"
      onBlur={(event) => {
        if (
          !editing ||
          event.currentTarget.contains(event.relatedTarget) ||
          (event.relatedTarget instanceof Element && event.relatedTarget.closest('.ctxmenu'))
        )
          return;
        binding.current?.buffer.trigger('editorBlur');
      }}
    >
      {editing && lock && (
        <div id={readOnlyNoteId} className="viewer__banner" role="note">
          {MD_EDIT_COPY.readOnlyNote(lock.refusal)}
          <button type="button" className="btn" onClick={() => setSource(true)}>
            {MD_EDIT_COPY.openSource}
          </button>
        </div>
      )}
      {saveStatus?.phase === 'conflict' && (
        <SaveConflictBanner path={doc.path} name={baseName} conflict={saveStatus.conflict} />
      )}
      {saveStatus?.phase === 'failed' && (
        <div className="viewer__banner viewer__banner--error" role="alert">
          {MD_EDIT_COPY.saveFailed(saveStatus.error)}
        </div>
      )}
      {editing && refused && (
        <div className="viewer__banner viewer__banner--error" role="alert">
          <span>{MD_EDIT_COPY.refused(refused.reason)}</span>
          <div className="viewer__banner-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (editor.current?.undo()) setRefused(null);
                editor.current?.focus();
              }}
            >
              {MD_EDIT_COPY.undoLastChange}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void navigator.clipboard.writeText(refused.blockText).catch(() => {
                  pushToast({ message: MD_EDIT_COPY.copyFailed, variant: 'error' });
                });
              }}
            >
              {MD_EDIT_COPY.copyBlockText}
            </button>
          </div>
        </div>
      )}
      <div className="viewer__markdown-page">
        <div className="viewer__controls">
          {tocAvailable && (
            <button
              type="button"
              className="iconbtn iconbtn--sm viewer__toggle"
              aria-label="Outline"
              title="Outline"
              aria-expanded={tocOpen}
              onClick={() => setTocOpen((v) => !v)}
            >
              <ListTree size={14} />
            </button>
          )}
          <button
            type="button"
            className="iconbtn iconbtn--sm viewer__toggle"
            aria-label="View source"
            title="View source"
            onClick={() => setSource(true)}
          >
            <Code size={14} />
          </button>
        </div>
        {tocAvailable && (
          <MarkdownToc
            entries={tocEntries}
            activeId={activeId}
            onJump={jumpToHeading}
            open={tocOpen}
            collapsed={tocCollapsed}
            onToggleCollapse={toggleTocCollapsed}
          />
        )}
        {findOpen && (
          <MdFindBar
            query={findQuery}
            ordinal={findStats.ordinal}
            count={findStats.count}
            focusNonce={findFocusNonce}
            onQueryChange={setFindQuery}
            onNext={() => findStep('next')}
            onPrev={() => findStep('prev')}
            onClose={closeFind}
          />
        )}
        {editing ? (
          <div
            className="viewer__markdown-editor"
            ref={mdFocusRef}
            tabIndex={-1}
            onContextMenu={openMarkdownMenu}
          >
            {boundPath === doc.path && (
              <MarkdownEditor
                key={doc.path}
                ref={editor}
                path={doc.path}
                text={editorText}
                readOnly={lock !== null}
                onText={onEditorText}
                onRefused={onEditorRefused}
                onDocChanged={onEditorChanged}
                onLinkActivate={onEditorLink}
              />
            )}
            <div className="sr-only" role="status">
              {diskAnnouncement > 0 && (
                <span key={diskAnnouncement}>{MD_EDIT_COPY.updatedOnDisk}</span>
              )}
            </div>
          </div>
        ) : (
          <div
            className="markdown viewer__markdown-scroll"
            ref={mdFocusRef}
            tabIndex={-1}
            onContextMenu={openMarkdownMenu}
          >
            {doc.content.trim().length === 0 ? (
              <EmptyState
                variant="inline"
                icon={<IconDoc size={26} />}
                title="Empty document"
                hint="This file has no content."
              />
            ) : (
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={markdownComponents}
              >
                {doc.content}
              </ReactMarkdown>
            )}
          </div>
        )}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
