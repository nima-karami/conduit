import { split } from '@conduit/workspace/contracts/machine-id';
import { isGoldenPath, langFromPath } from '@conduit/workspace/lang';
import { isHtmlDocPath, mediaKindForPath, pdfKindForPath } from '@conduit/workspace/media-kind';
import type { FileContentDTO, FileDiffDTO } from '@conduit/workspace/protocol';
import type { Session } from '@conduit/workspace/types';
import { planRootFromPath } from '@conduit/workspace/workbench/plan-path';
import { type ReactNode, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { post } from '../bridge';
import { FileBarWait } from '../files/file-bar-wait';
import { getHtmlView, type HtmlView, subscribeHtmlView } from '../html/html-view-store';
import { HtmlViewer } from '../html/html-viewer';
import { diffLoad, drawnLoad, fileLoad, leaveLoad } from '../load-times';
import { Loading } from '../loading/loading';
import type { Kind } from '../loading/skeleton';
import { MarkdownViewer } from '../markdown/markdown-viewer';
import { BreadcrumbBar } from '../navigation/breadcrumb-bar';
import { PdfViewer } from '../pdf/pdf-viewer';
import { PlanView } from '../plans/plan-view';
import { scopeDiffArgs } from '../review/review-scope';
import { useSettings } from '../settings/settings';
import {
  CONFLICTED_NOTICE,
  DIFF_READ_ERROR_NOTICE,
  diffTabState,
  emptySideNotice,
} from '../source-control/diff-tab-scope';
import { DiffViewer } from '../source-control/diff-viewer';
import { CodeViewer } from './code-viewer';
import { getDirtySnapshot, subscribeDirty } from './dirty-store';
import type { OpenDoc, OpenMode } from './docs';
import { tabStateKey, useEditorGroup } from './editor-group-context';
import { getSaveEntry } from './save-registry';

export function DocView({
  doc,
  file,
  diff,
  activeSession,
  onOpenFile,
  onReviewCommit,
  onClearSideBySide,
  onCloseDoc,
  onRetryDiff,
  onOpenFullDiff,
}: {
  doc: OpenDoc;
  file?: FileContentDTO;
  diff?: FileDiffDTO;
  /** diff docs only: re-read after a failed read (the Error state's Retry). */
  onRetryDiff?: (doc: OpenDoc) => void;
  /** diff docs only: open the unscoped diff from a scoped tab that turned out conflicted. */
  onOpenFullDiff?: (doc: OpenDoc) => void;
  /** The active session — the breadcrumb derives its root cwd from it. */
  activeSession?: Session | undefined;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
  /** A deleted plan offers Close, the only view that closes its own tab (spec §8). */
  onCloseDoc?: ((id: string) => void) | undefined;
  /** git-blame: open the clicked line's commit in the Review tab (from the blame lens);
   * `repoRoot`/`sessionId` scope it to the blamed file's own repo (see CodeViewer). */
  onReviewCommit?: (sha: string, subject: string, repoRoot?: string, sessionId?: string) => void;
  /** diff docs only: consume the one-time `sideBySide` override once the tab's own toggle fires. */
  onClearSideBySide?: (id: string) => void;
}) {
  const { settings } = useSettings();
  const stateKey = tabStateKey(doc.id, useEditorGroup());
  const htmlView = useSyncExternalStore(
    subscribeHtmlView,
    useCallback(
      () => getHtmlView(stateKey, settings.htmlDefaultView),
      [stateKey, settings.htmlDefaultView],
    ),
  );
  const load =
    doc.kind === 'diff'
      ? diffLoad(doc.path, scopeDiffArgs(doc.diffScope ?? 'all'))
      : fileLoad(doc.path);
  const content = doc.kind === 'diff' ? diff : file;
  // A picture and a PDF say themselves when they are drawn.
  const later = doc.kind === 'file' && !file?.error && !!(file?.image || file?.pdf);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an agent that shows the same tab is opened anew.
  useEffect(() => {
    if (content && !later) drawnLoad(load);
  }, [load, content, later, doc.sessionId]);
  useEffect(() => () => leaveLoad(load), [load]);
  const dirtySet = useSyncExternalStore(subscribeDirty, getDirtySnapshot, getDirtySnapshot);
  // A rendered document sits on the panel's fill, breadcrumb included; source sits on the code
  // surface. Decided here because the breadcrumb is the panel's edge, not the viewer's.
  const docPage =
    doc.kind === 'file' &&
    !isGoldenPath(doc.path) &&
    (file?.language === 'markdown' || (isHtmlDocPath(doc.path) && htmlView === 'preview'));
  // A plan is read by its own store.
  const onItsWay = !file && split(doc.path).machine !== null && planRootFromPath(doc.path) === null;
  return (
    <div className={`docpanel${docPage ? ' docpage' : ''}`}>
      {/* Frame 8b / §7.7: the breadcrumb is the doc panel's own top edge, not a fifth stacked
          chrome band. */}
      {doc.kind === 'file' && onOpenFile && (
        <BreadcrumbBar
          filePath={doc.path}
          language={file?.language ?? ''}
          activeSession={activeSession}
          onOpenFile={onOpenFile}
        >
          <FileBarWait key={doc.path} path={doc.path} waiting={onItsWay} />
        </BreadcrumbBar>
      )}
      <div className="docpanel__body">
        <DocBody
          doc={doc}
          stateKey={stateKey}
          file={file}
          diff={diff}
          htmlDefaultView={settings.htmlDefaultView}
          dirty={dirtySet.has(doc.path)}
          onOpenFile={onOpenFile}
          onReviewCommit={onReviewCommit}
          onClearSideBySide={onClearSideBySide}
          onCloseDoc={onCloseDoc}
          onRetryDiff={onRetryDiff}
          onOpenFullDiff={onOpenFullDiff}
        />
      </div>
    </div>
  );
}

/** A diff tab's body: one of spec 2026-09-22-scoped-diff-tabs §2's states. */
function DiffTabBody({
  doc,
  stateKey,
  diff,
  onOpenFile,
  onClearSideBySide,
  onRetryDiff,
  onOpenFullDiff,
}: {
  doc: OpenDoc;
  stateKey: string;
  diff?: FileDiffDTO;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
  onClearSideBySide?: (id: string) => void;
  onRetryDiff?: (doc: OpenDoc) => void;
  onOpenFullDiff?: (doc: OpenDoc) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const state = diffTabState(diff, doc.diffScope);
  const name = doc.path.split(/[\\/]/).filter(Boolean).pop() ?? doc.path;
  const noticeText =
    state === 'error'
      ? DIFF_READ_ERROR_NOTICE
      : state === 'conflicted'
        ? CONFLICTED_NOTICE
        : state === 'empty' && doc.diffScope
          ? emptySideNotice(doc.diffScope, name)
          : '';

  let body: ReactNode;
  if (!diff) body = null;
  else if (state === 'error' || state === 'conflicted' || state === 'empty')
    body = (
      <div className="viewer__notice viewer__notice--stacked">
        <div>{noticeText}</div>
        {state === 'error' && onRetryDiff && (
          <button
            type="button"
            className="btn viewer__notice-action"
            onClick={() => {
              // The button unmounts once the read lands, whatever it returns; the tab body
              // outlives both outcomes, so focus parked there never falls to <body>.
              bodyRef.current?.focus();
              onRetryDiff(doc);
            }}
          >
            Retry
          </button>
        )}
        {state === 'conflicted' && onOpenFullDiff && (
          <button
            type="button"
            className="btn viewer__notice-action"
            onClick={() => onOpenFullDiff(doc)}
          >
            Open full diff
          </button>
        )}
      </div>
    );
  else
    body = (
      <DiffViewer
        doc={diff}
        viewStateId={stateKey}
        onOpenFile={onOpenFile}
        initialSideBySide={doc.sideBySide}
        onSideBySideToggled={() => onClearSideBySide?.(doc.id)}
        showWhitespace={doc.diffScope !== undefined}
      />
    );
  return (
    <div className="difftab" ref={bodyRef} tabIndex={-1}>
      <Loading
        ready={diff !== undefined}
        kind={mediaKindForPath(doc.path) === 'image' ? 'picture' : 'review'}
        label="Loading diff…"
      >
        {body}
      </Loading>
      {/* Mounted with the tab, so a change of text is announced (a live region that mounts
          already holding its text often is not). */}
      <div className="sr-only" aria-live="polite">
        {noticeText}
      </div>
    </div>
  );
}

function DocBody({
  doc,
  stateKey,
  file,
  diff,
  htmlDefaultView,
  dirty,
  onOpenFile,
  onReviewCommit,
  onClearSideBySide,
  onCloseDoc,
  onRetryDiff,
  onOpenFullDiff,
}: {
  doc: OpenDoc;
  stateKey: string;
  file?: FileContentDTO;
  diff?: FileDiffDTO;
  htmlDefaultView: HtmlView;
  dirty: boolean;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
  onReviewCommit?: (sha: string, subject: string, repoRoot?: string, sessionId?: string) => void;
  onClearSideBySide?: (id: string) => void;
  onCloseDoc?: ((id: string) => void) | undefined;
  onRetryDiff?: (doc: OpenDoc) => void;
  onOpenFullDiff?: (doc: OpenDoc) => void;
}) {
  if (doc.kind === 'diff') {
    return (
      <DiffTabBody
        doc={doc}
        stateKey={stateKey}
        diff={diff}
        onOpenFile={onOpenFile}
        onClearSideBySide={onClearSideBySide}
        onRetryDiff={onRetryDiff}
        onOpenFullDiff={onOpenFullDiff}
      />
    );
  }
  // A plan IS a .md file and only its path distinguishes it (no DocKind) — and it routes BEFORE
  // the doc store's generic loading/error branches, not after, because the plan store is what
  // reads it. Behind the generic branch, deleting an open plan left the pane stuck on "File could
  // not be read." and the not-found state's Recreate empty / Close (spec §8) unreachable.
  // `file` rides along only so a plan the plan store refused to read can still show its bytes.
  const planRoot = planRootFromPath(doc.path);
  if (planRoot !== null)
    return (
      <PlanView
        doc={doc}
        viewStateId={stateKey}
        root={planRoot}
        sessionId={doc.sessionId}
        file={file}
        onClose={onCloseDoc}
      />
    );
  return (
    <Loading
      ready={file !== undefined}
      kind={fileKind(doc.path)}
      label="Loading…"
      framed={isHtmlDocPath(doc.path)}
    >
      {file && (
        <FileBody
          doc={doc}
          stateKey={stateKey}
          file={file}
          htmlDefaultView={htmlDefaultView}
          dirty={dirty}
          onOpenFile={onOpenFile}
          onReviewCommit={onReviewCommit}
        />
      )}
    </Loading>
  );
}

/** What the file will look like, as far as its path tells before it is read. */
function fileKind(path: string): Kind {
  if (mediaKindForPath(path) === 'image') return 'picture';
  if (pdfKindForPath(path) || isHtmlDocPath(path)) return 'page';
  return langFromPath(path) === 'markdown' ? 'text' : 'code';
}

function FileBody({
  doc,
  stateKey,
  file,
  htmlDefaultView,
  dirty,
  onOpenFile,
  onReviewCommit,
}: {
  doc: OpenDoc;
  stateKey: string;
  file: FileContentDTO;
  htmlDefaultView: HtmlView;
  dirty: boolean;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
  onReviewCommit?: (sha: string, subject: string, repoRoot?: string, sessionId?: string) => void;
}) {
  if (file.error) return <div className="viewer__notice">{file.error}</div>;
  // Order: diff → image (handled inside CodeViewer) → pdf → html → markdown → code.
  if (file.pdf) return <PdfViewer doc={file} focusKey={stateKey} />;
  // An expected-output fixture: its bytes are the point, never a rendering of them.
  const rendered = !isGoldenPath(doc.path);
  // The EXTENSION, never `file.language`: packages/workspace/lang.ts assigns 'html' to .vue and .svelte too.
  if (rendered && isHtmlDocPath(doc.path))
    return (
      <HtmlViewer
        doc={file}
        docId={stateKey}
        fallbackView={htmlDefaultView}
        dirty={dirty}
        onOpenExternally={(path) => post({ type: 'openExternalPath', path })}
        onSave={() => getSaveEntry(doc.path)?.save() ?? Promise.resolve(false)}
      />
    );
  if (rendered && file.language === 'markdown')
    return <MarkdownViewer doc={file} viewStateId={stateKey} onOpenFile={onOpenFile} />;
  return (
    <CodeViewer
      doc={file}
      viewStateId={stateKey}
      sessionId={doc.sessionId}
      onReviewCommit={onReviewCommit}
    />
  );
}
