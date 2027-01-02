import { canonicalPath } from '@conduit/workspace/canonical-path';
import type {
  BlameLine,
  FileContentDTO,
  HostToWebview,
  ReviewNote,
} from '@conduit/workspace/protocol';
import * as monaco from 'monaco-editor';
import type { JSX as ReactJSX } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fontZoomTarget } from '../appearance/font-zoom';
import { paletteKey } from '../appearance/themes';
import { post, subscribe } from '../bridge';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { isPendingNativeFileDrag, matchNativeFileDrop } from '../drag-drop/native-file-drag';
import { isNewestRead } from '../host/file-reads';
import {
  IconCommand,
  IconCompare,
  IconCopy,
  IconDoc,
  IconGraph,
  IconHistory,
  IconSearch,
  IconSparkle,
} from '../icons';
import { ImageViewer } from '../images/image-viewer';
import { hasCodeNavigation, runNavCommand } from '../language-tools/ts-nav';
import { sendMention } from '../messages/mention-bus';
import { cutSelection, pasteClipboard, runEditorCommand } from '../monaco/monaco-commands';
import { monacoKeybindingFor } from '../monaco/monaco-keybinding';
import { MONACO_KEY_TABLES, registerCodeViewerEditor } from '../monaco/monaco-nav-keybindings';
import { monacoOverflowHost } from '../monaco/monaco-overflow-host';
import { codeFontFamily, ensureTheme } from '../monaco/monaco-theme';
import { gotoInflight } from '../monaco/monaco-warmup';
import { SLIM_SCROLLBAR } from '../monaco/scrollbar';
import { useCodeFont } from '../monaco/use-code-font';
import {
  dropNavChords,
  formatMonacoHint,
  isNavOverridden,
  navMenuHints,
} from '../navigation/nav-keybindings';
import { useNoteMarkers } from '../notes/use-note-markers';
import { pushToast } from '../overlays/toast-store';
import { relativeTime } from '../relative-time';
import { setNoteTarget } from '../review/review-note-target';
import { registerSelection } from '../selection-registry';
import { useSettings } from '../settings/settings';
import { useWindowSize } from '../shell/window-size';
import { effectiveCombo, isMac, SHORTCUT_ACTIONS } from '../shortcuts';
import { markerIndexAtLine, OVERVIEW_RULER_WIDTH } from '../source-control/change-decorations';
import { registerChangeNav } from '../source-control/change-nav-registry';
import { ChangePeek } from '../source-control/change-peek';
import {
  type ChangeMarkersApi,
  DEGRADED_HINT,
  useChangeMarkers,
} from '../source-control/use-change-markers';
import { makeDebouncedFlush } from '../use-debounced-flush';
import { usePeekZone } from '../use-peek-zone';
import { getViewState, setViewState, VIEW_STATE_DEBOUNCE_MS } from '../view-state-store';
import { AUTO_SAVE_COPY } from './auto-save-copy';
import { useEditorGroup } from './editor-group-context';
import { buildEditorMenuItems, type EditorMenuIconKey, NAVIGATION } from './editor-menu';
import { isSignificantJump } from './editor-nav';
import { ensureFileModel } from './file-model';
import { fileSaves, useFileSaveStatus } from './file-saves';
import { registerFocusTarget } from './focus-targets';
import {
  emitCursorJump,
  NAV_REVEAL_SOURCE,
  registerNavEditor,
  revealInEditor,
} from './nav-editors';
import { readOnlyState } from './read-only-doc';
import { publishCursor, subscribeReveal, takeReveal } from './reveals';
import { SaveConflictBanner } from './save-conflict-banner';

/**
 * Monaco answers an edit attempt on a read-only editor with a popup above the cursor line, and
 * that popup is placed against the PAGE (it may overflow the editor), so on line 1 it lands on the
 * banner above the editor. Every read-only doc here has a banner that already says so: one notice,
 * not two stacked. Reached by id — the class isn't exported.
 */
function silenceReadOnlyPopup(editor: monaco.editor.IStandaloneCodeEditor): void {
  editor.getContribution('editor.contrib.readOnlyMessageController')?.dispose();
}

/** Cursor and viewport on the last line. Tagged as a reveal so nav history doesn't record it. */
function revealEnd(editor: monaco.editor.IStandaloneCodeEditor): void {
  const model = editor.getModel();
  if (!model) return;
  const line = model.getLineCount();
  editor.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) }, NAV_REVEAL_SOURCE);
  editor.revealLine(line);
}

function isScrolledToEnd(editor: monaco.editor.IStandaloneCodeEditor): boolean {
  const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
  return (
    editor.getScrollTop() + editor.getLayoutInfo().height >= editor.getScrollHeight() - lineHeight
  );
}

/** A tail window's line numbers are not the file's, so a line-addressed navigation can't be
 *  mapped onto it: show the end and say so (spec 2026-10-08-language-support §2.5, D5). */
function revealTail(editor: monaco.editor.IStandaloneCodeEditor, staged?: { line: number }): void {
  if (staged) pushToast({ message: AUTO_SAVE_COPY.tailLine(staged.line), variant: 'info' });
  revealEnd(editor);
}

const MENU_ICONS: Record<EditorMenuIconKey, ReactJSX.Element> = {
  copy: <IconCopy size={14} />,
  search: <IconSearch size={14} />,
  graph: <IconGraph size={14} />,
  command: <IconCommand size={14} />,
  doc: <IconDoc size={14} />,
  mention: <IconSparkle size={14} />,
  history: <IconHistory size={14} />,
  compare: <IconCompare size={14} />,
};

/** The combo currently bound to an app shortcut action, '' when the action is unknown. */
const comboFor = (actionId: string, overrides: Record<string, string>): string => {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === actionId);
  return action ? effectiveCombo(action, overrides) : '';
};

/**
 * VS Code accelerators for the navigation commands, keyed by the built-in command id.
 *
 * Monaco binds these itself, but the built-in keybinding would run the command DIRECTLY —
 * skipping the in-flight indicator, the deadline and the still-indexing message. Re-binding
 * them to our own actions (which delegate to the same command) keeps the keyboard path and
 * the menu path identical, and puts the commands in the command palette.
 */
const NAV_KEYBINDINGS: Record<string, number[]> = {
  'editor.action.revealDefinition': [monaco.KeyCode.F12],
  'editor.action.goToImplementation': [monaco.KeyMod.CtrlCmd | monaco.KeyCode.F12],
  'editor.action.goToReferences': [monaco.KeyMod.Shift | monaco.KeyCode.F12],
  'editor.action.peekDefinition': [monaco.KeyMod.Alt | monaco.KeyCode.F12],
  'editor.action.referenceSearch.trigger': [
    monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.F12,
  ],
};

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

// An edit-driven cursor move is never an R3 jump; these reasons back up the content-change flag
// (docs/plans/2026-09-22-editor-nav-history.plan.md, Settled decisions).
const EDIT_REASONS: ReadonlySet<monaco.editor.CursorChangeReason> = new Set([
  monaco.editor.CursorChangeReason.ContentFlush,
  monaco.editor.CursorChangeReason.RecoverFromMarkers,
  monaco.editor.CursorChangeReason.Paste,
  monaco.editor.CursorChangeReason.Undo,
  monaco.editor.CursorChangeReason.Redo,
]);

export function CodeViewer({
  doc,
  viewStateId,
  focusKey,
  sessionId,
  onReviewCommit,
}: {
  doc: FileContentDTO;
  // Defaults to the `file:` doc id; the markdown "View source" toggle passes a distinct id so
  // its transient Monaco view state can't clobber the rendered-mode scroll under the same path.
  viewStateId?: string;
  /** The focus-target key (focus-targets.ts); a source view passes its outer viewer's. */
  focusKey?: string;
  /** Owning session — scopes the `git:blame` request to that session's repo. */
  sessionId?: string;
  /** git-blame: open the clicked line's commit in Review (the sha is the full oid). `repoRoot`
   * (the blamed file's OWN repo) and `sessionId` (the doc's owning session) scope the Review to
   * that repo — otherwise a split/multi-repo click looks the commit up in the pinned repo. */
  onReviewCommit?: (sha: string, subject: string, repoRoot?: string, sessionId?: string) => void;
}) {
  const group = useEditorGroup();
  const vsId = viewStateId ?? `file:${doc.path}`;
  const focusAs = focusKey ?? vsId;
  // Read via refs inside the mount-bound editor effect so a new prop identity (onReviewCommit
  // is a fresh arrow each render) never re-creates the editor.
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const onReviewCommitRef = useRef(onReviewCommit);
  onReviewCommitRef.current = onReviewCommit;
  const ref = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const saveStatus = useFileSaveStatus(doc.path);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [resolving, setResolving] = useState(false);
  const { settings, update } = useSettings();
  const palette = paletteKey(settings);
  // In a ref so the mount-bound Alt+Z action toggles the current value without re-binding.
  const wordWrapRef = useRef(settings.wordWrap);
  wordWrapRef.current = settings.wordWrap;
  const minimap = useWindowSize() !== 'phone' && settings.editorMinimap;
  const minimapRef = useRef(minimap);
  minimapRef.current = minimap;
  // The live editor as STATE, not just a ref: the change-marker hook has to re-run when a new
  // instance is created, and a ref mutation doesn't re-render.
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  // Read by the change actions and the context menu, both of which are built once.
  const changesRef = useRef<ChangeMarkersApi | null>(null);
  // Read at right-click time so a rebind shows on the menu row without re-creating the editor.
  const shortcutsRef = useRef(settings.shortcuts);
  shortcutsRef.current = settings.shortcuts;
  // The mount-bound save, for the Save action the settings-keyed effect re-registers.
  const saveRef = useRef<(() => Promise<boolean>) | null>(null);
  // Read at mount without becoming an effect dep (a dep would recreate the editor on
  // every zoom step). Live changes flow through updateOptions below.
  const editorFontRef = useRef(settings.editorFontSize);
  editorFontRef.current = settings.editorFontSize;
  // Read at mount only: a save rewrites doc.content, and recreating the editor on it dropped
  // keyboard focus after every save (plan run notes C8). Later changes go through the attach
  // effect below, which updates the model in place.
  const docRef = useRef(doc);
  docRef.current = doc;
  // Set by the editor effect: drops what the blame lens knew about the old content.
  const onReseedRef = useRef<(() => void) | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another language, or a file that stops being binary, needs a new editor; both reach it through docRef.
  useEffect(() => {
    if (!ref.current) return;
    const theme = ensureTheme();
    const lock = readOnlyState(docRef.current);
    const readOnly = lock !== null;
    const tail = docRef.current.window === 'tail';
    const model = ensureFileModel(docRef.current);
    const editor = monaco.editor.create(ref.current, {
      model,
      theme,
      ariaLabel: doc.path.split(/[\\/]/).pop(),
      // Binary files render a notice instead, so this never exposes a writable
      // buffer for a non-text file. A window of the file, or text a save could alter, is never
      // editable either (the save store refuses it as well).
      readOnly,
      automaticLayout: true,
      overflowWidgetsDomNode: monacoOverflowHost(),
      fixedOverflowWidgets: true,
      minimap: {
        enabled: minimapRef.current,
        // Character rendering makes the map a texture; Lane A needs it to be a MAP, with the
        // change marks legible on it (spec 2026-08-27-review-supercharge §2 Lane A).
        renderCharacters: false,
        showSlider: 'mouseover',
      },
      // Monaco derives the overview ruler's width from the vertical scrollbar and splits it
      // between two lanes, so 14px gave the change lane 6px — a 6x6 dot at the far right edge.
      // 20px buys 9px for changes and leaves 10px for errors/warnings (spec §4 decision 3).
      scrollbar: { ...SLIM_SCROLLBAR, verticalScrollbarSize: OVERVIEW_RULER_WIDTH },
      // Suppress Monaco's own off-theme menu; onContextMenu below opens the app's shared one.
      contextmenu: false,
      fontFamily: codeFontFamily(),
      fontSize: editorFontRef.current,
      // A multiplier, so it follows the font size setting.
      lineHeight: 1.6,
      scrollBeyondLastLine: false,
      padding: { top: 16 },
      wordWrap: wordWrapRef.current ? 'on' : 'off',
      // Frame 8b washes the whole current-line row. Still no box outline around it —
      // editor.lineHighlightBorder is transparent (monaco-theme.ts).
      renderLineHighlight: 'all',
    });
    editorRef.current = editor;
    const editorNode = ref.current;
    const onFilesDragOver = (event: DragEvent) => {
      if (
        !event.dataTransfer ||
        !isPendingNativeFileDrag(event.dataTransfer) ||
        editor.getOption(monaco.editor.EditorOption.readOnly)
      )
        return;
      event.dataTransfer.dropEffect = 'copy';
    };
    const onFilesDrop = (event: DragEvent) => {
      if (!event.dataTransfer || editor.getOption(monaco.editor.EditorOption.readOnly)) return;
      const drag = matchNativeFileDrop(event.dataTransfer);
      if (
        !drag ||
        !event.target ||
        !editor.getTargetAtClientPoint(event.clientX, event.clientY)?.position
      )
        return;
      // Let Monaco handle the drop position, text edits and undo as it does for HTML drags.
      event.preventDefault();
      event.stopPropagation();
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('text/plain', drag.paths.join('\n'));
      event.target.dispatchEvent(
        new DragEvent('drop', {
          bubbles: true,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
          dataTransfer,
        }),
      );
    };
    editorNode?.addEventListener('dragover', onFilesDragOver, true);
    editorNode?.addEventListener('drop', onFilesDrop, true);

    if (readOnly) silenceReadOnlyPopup(editor);

    const unregisterSelection = registerSelection(
      doc.path,
      {
        getSelectedText: () => {
          const range = editor.getSelection();
          return range ? (editor.getModel()?.getValueInRange(range) ?? '') : '';
        },
      },
      group,
    );
    saveRef.current = () => fileSaves.save(doc.path, 'manual');

    // If we arrived via cross-file go-to-definition, reveal the target. An explicit reveal WINS
    // over saved-scroll restore (spec 2026-06-30 §3); only restore the saved view state otherwise.
    const pos = takeReveal(doc.path, group);
    if (tail) {
      // A tail window is opened for its newest lines, and its content shifts on every append, so
      // a saved scroll position is meaningless here.
      revealTail(editor, pos);
    } else if (pos) {
      revealInEditor(editor, pos);
    } else {
      const saved = getViewState(vsId);
      if (saved?.kind === 'monaco' && saved.state) editor.restoreViewState(saved.state);
    }

    // Capture scroll+cursor+selection+folding via one saveViewState; debounced live + a sync
    // final capture on teardown (the safety net).
    const captureViewState = () => {
      const ed = editorRef.current;
      if (ed) setViewState(vsId, { kind: 'monaco', state: ed.saveViewState() });
    };
    const debouncedCapture = makeDebouncedFlush(captureViewState, VIEW_STATE_DEBOUNCE_MS);
    const scrollSub = editor.onDidScrollChange(() => debouncedCapture.schedule());

    // Every navigation entry point — this action list, F12, and the context menu — goes
    // through `runNavCommand`, which owns the outcome AND its message (including the non-TS
    // notice this used to raise itself). See
    // docs/specs/archive/2026-08-21-goto-definition-flows.md contract 3.
    const navigate = (actionId: string) => {
      void runNavCommand(editor, actionId);
    };
    // Right-click opens the app's shared context menu (Monaco's native one is
    // suppressed via `contextmenu: false`). The menu's "Go to Definition" routes to
    // our custom `agentdeck.goToDefinition` — the built-in TS one can't navigate
    // cross-file from a standalone editor.
    const ctxSub = editor.onContextMenu((e) => {
      e.event.preventDefault();
      const mdl = editor.getModel();
      const sel = editor.getSelection();
      const hasSelection = !!sel && !sel.isEmpty();
      const canGoToDefinition = !!mdl && hasCodeNavigation(mdl.getLanguageId());
      const specs = buildEditorMenuItems({
        readOnly,
        hasSelection,
        canGoToDefinition,
        hasChanges: (changesRef.current?.markers.length ?? 0) > 0,
        changeCombos: {
          next: comboFor('nextChange', shortcutsRef.current),
          prev: comboFor('prevChange', shortcutsRef.current),
        },
        navHints: navMenuHints(shortcutsRef.current, (c) => formatMonacoHint(c, isMac)),
      });
      // Viewport coords for the fixed-position menu; posx/posy are page-based and would drift.
      setMenu({
        x: e.event.browserEvent.clientX,
        y: e.event.browserEvent.clientY,
        items: specs.map((s) => ({
          label: s.label,
          icon: s.iconKey ? MENU_ICONS[s.iconKey] : undefined,
          disabled: s.disabled,
          separatorBefore: s.separatorBefore,
          hint: s.hint,
          onClick: () => {
            editor.focus();
            if (s.action.kind === 'nav') {
              navigate(s.action.actionId);
            } else if (s.action.kind === 'copy') {
              // Read at click-time (not the build-time closure) so Copy reflects the live selection.
              const range = editor.getSelection();
              const text = range ? (editor.getModel()?.getValueInRange(range) ?? '') : '';
              void navigator.clipboard?.writeText(text);
            } else if (s.action.kind === 'cut' || s.action.kind === 'paste') {
              const change = s.action.kind === 'cut' ? cutSelection : pasteClipboard;
              const refused = `${s.label} failed: clipboard is unavailable.`;
              void change(editor).then((done) => {
                if (!done) pushToast({ message: refused, variant: 'info' });
              });
            } else if (s.action.kind === 'mention') {
              const range = editor.getSelection();
              if (range) {
                sendMention({
                  path: doc.path,
                  startLine: range.startLineNumber,
                  endLine: range.endLineNumber,
                });
              }
            } else {
              void runEditorCommand(editor, s.action.actionId);
            }
          },
        })),
      });
    });
    // Ctrl/Cmd+Click also navigates to definition. A Ctrl+click that lands off a symbol gets
    // the same inline, auto-dismissing note as any other miss — but on a file with no
    // navigation, or whose language server is unavailable, it stays silent, because Ctrl+click
    // is not a deliberate request the way a menu row is, and a toast for every stray
    // modifier-click would be.
    const mouseSub = editor.onMouseDown((e) => {
      if ((e.event.ctrlKey || e.event.metaKey) && e.target.position) {
        const mdl = editor.getModel();
        if (!mdl || !hasCodeNavigation(mdl.getLanguageId())) return;
        editor.setPosition(e.target.position);
        void runNavCommand(editor, 'editor.action.revealDefinition', { gesture: 'pointer' });
      }
    });

    // Drive the breadcrumb bar's cursor position (E3).
    const cursorSub = editor.onDidChangeCursorPosition((e) => {
      const mdl = editor.getModel();
      if (!mdl) return;
      publishCursor({ path: doc.path, offset: mdl.getOffsetAt(e.position), group });
    });
    // Seed it once so the breadcrumb populates immediately.
    const initPos = editor.getPosition();
    if (initPos && model)
      publishCursor({ path: doc.path, offset: model.getOffsetAt(initPos), group });

    let blameCursorSub: monaco.IDisposable | null = null;
    let blameUnsub: (() => void) | null = null;
    // --- Git blame lens (git-blame) --------------------------------------------------------
    // Low-noise v1: a single trailing lens on the ACTIVE line only (GitLens-style), rendered as
    // a clickable content widget so a committed line links to its Review; an uncommitted line is
    // labelled and inert. Blame is fetched on toggle-on and kept in a per-line map.
    let blameOn = false;
    let blameByLine = new Map<number, BlameLine>();
    let blameRoot: string | undefined; // the blamed file's own repo, from git:blameResult
    const lensNode = document.createElement('div');
    lensNode.className = 'blame-lens';
    let lensTarget: BlameLine | null = null; // the commit the lens currently links to (or null)
    lensNode.addEventListener('click', () => {
      if (lensTarget && !lensTarget.uncommitted)
        onReviewCommitRef.current?.(
          lensTarget.sha,
          lensTarget.summary,
          blameRoot,
          sessionIdRef.current,
        );
    });
    let lensPosition: monaco.IPosition | null = null;
    const lensWidget: monaco.editor.IContentWidget = {
      getId: () => 'agentdeck.blameLens',
      getDomNode: () => lensNode,
      getPosition: () =>
        lensPosition
          ? {
              position: lensPosition,
              preference: [monaco.editor.ContentWidgetPositionPreference.EXACT],
            }
          : null,
    };
    editor.addContentWidget(lensWidget);

    const renderLens = () => {
      const mdl = editor.getModel();
      const p = editor.getPosition();
      const bl = blameOn && mdl && p ? blameByLine.get(p.lineNumber) : undefined;
      if (!bl || !mdl || !p) {
        lensTarget = null;
        lensPosition = null;
        lensNode.textContent = '';
        editor.layoutContentWidget(lensWidget);
        return;
      }
      if (bl.uncommitted) {
        lensTarget = null;
        lensNode.textContent = bl.author;
        lensNode.dataset.clickable = 'false';
      } else {
        lensTarget = bl;
        lensNode.textContent = `${bl.author}, ${relativeTime(bl.authorTime * 1000)} · ${bl.summary}`;
        lensNode.dataset.clickable = 'true';
      }
      lensPosition = { lineNumber: p.lineNumber, column: mdl.getLineMaxColumn(p.lineNumber) };
      editor.layoutContentWidget(lensWidget);
    };

    const requestBlame = () => {
      const sid = sessionIdRef.current;
      if (sid) post({ type: 'git:blame', sessionId: sid, path: doc.path });
    };
    blameCursorSub = editor.onDidChangeCursorPosition(() => renderLens());
    blameUnsub = subscribe((msg: HostToWebview) => {
      if (
        msg.type === 'git:blameResult' &&
        msg.sessionId === sessionIdRef.current &&
        msg.path === doc.path &&
        isNewestRead(msg)
      ) {
        blameByLine = new Map(msg.lines.map((l) => [l.line, l]));
        blameRoot = msg.root;
        if (msg.error) pushToast({ message: msg.error, variant: 'error' });
        renderLens();
      }
    });
    editor.addAction({
      id: 'agentdeck.toggleGitBlame',
      label: 'Toggle Git Blame',
      run: () => {
        blameOn = !blameOn;
        if (blameOn) requestBlame();
        else {
          blameByLine = new Map();
          blameRoot = undefined;
        }
        renderLens();
      },
    });
    onReseedRef.current = () => {
      if (!blameOn) return;
      blameByLine = new Map();
      renderLens();
      requestBlame();
    };

    const unregisterNav = registerNavEditor(doc.path, editor, group);
    const unregisterCodeViewer = registerCodeViewerEditor(editor);
    const unregisterFocus = registerFocusTarget(focusAs, editor);
    // R3 (docs/specs/archive/2026-09-22-editor-nav-history.md §2.2): judged per cursor event against the
    // previous one. Seeded after the reveal/restore above so that landing is never a jump.
    const seedPos = editor.getPosition();
    let lastPos = { line: seedPos?.lineNumber ?? 1, column: seedPos?.column ?? 1 };
    // Classified per event: an edit that moves no cursor (forward Delete, Replace All) must not
    // taint the next, unrelated cursor event, so the flag is cleared on EVERY cursor event. The
    // content event can also arrive AFTER the cursor event of its own edit (Undo/Redo and other
    // edits outside a view-model batch), so it only counts when the model moved past the version
    // the last cursor event already saw.
    let contentChanged = false;
    let versionAtCursor = model.getVersionId();
    const contentSub = model.onDidChangeContent(() => {
      if (model.getVersionId() !== versionAtCursor) contentChanged = true;
    });
    const jumpSub = editor.onDidChangeCursorPosition((e) => {
      const next = { line: e.position.lineNumber, column: e.position.column };
      const explicit = e.reason === monaco.editor.CursorChangeReason.Explicit;
      const move = {
        fromLine: lastPos.line,
        toLine: next.line,
        edited: !explicit && (contentChanged || EDIT_REASONS.has(e.reason)),
        tagged: e.source === NAV_REVEAL_SOURCE,
      };
      if (isSignificantJump(move)) emitCursorJump(doc.path, lastPos, next);
      lastPos = next;
      contentChanged = false;
      versionAtCursor = model.getVersionId();
    });
    // Widget, not text, blur: focus moving into Monaco's own find/rename widgets isn't leaving
    // the editor (plan run notes C6).
    const blurSub = editor.onDidBlurEditorWidget(() => {
      fileSaves.trigger(doc.path, 'editorBlur');
    });
    setEditor(editor);

    // Only the editor goes: the model is the tab's buffer, released with the tab (idle-models.ts).
    return () => {
      debouncedCapture.cancel();
      captureViewState(); // sync final capture BEFORE dispose, else saveViewState has no editor
      unregisterSelection();
      unregisterNav();
      unregisterCodeViewer();
      unregisterFocus();
      jumpSub.dispose();
      contentSub.dispose();
      scrollSub.dispose();
      mouseSub.dispose();
      ctxSub.dispose();
      cursorSub.dispose();
      blurSub.dispose();
      blameCursorSub?.dispose();
      blameUnsub?.();
      onReseedRef.current = null;
      editorNode?.removeEventListener('dragover', onFilesDragOver, true);
      editorNode?.removeEventListener('drop', onFilesDrop, true);
      editor.dispose();
      editorRef.current = null;
      setEditor(null);
    };
  }, [doc.path, doc.language, doc.binary, vsId, focusAs, group]);

  const readOnly = readOnlyState(doc);
  const notice = readOnly?.banner ?? null;
  const refusal = readOnly?.refusal ?? null;
  const partial = readOnly?.partial ?? false;
  const tail = doc.window === 'tail';
  const tailRef = useRef(tail);
  tailRef.current = tail;

  // A save or an external change arrives as new doc.content; the store reseeds a clean model in
  // place. Only a real reseed carries the view state across (so an agent's rewrite doesn't jump
  // the cursor): a save's own echo changes nothing, and restoring then would fight typing or IME.
  useEffect(() => {
    if (doc.binary) return;
    const ed = editorRef.current;
    const model = ed?.getModel();
    const version = model?.getVersionId();
    const view = ed?.saveViewState();
    const atEnd = tail && !!ed && isScrolledToEnd(ed);
    fileSaves.attach(doc.path, {
      diskContent: doc.content,
      hash: doc.hash,
      readOnly: refusal === null ? null : { refusal, partial },
    });
    if (!ed || !model || model.getVersionId() === version) return;
    if (atEnd) revealEnd(ed);
    else if (view) ed.restoreViewState(view);
    // The window's lines all moved under the old selection (spec 2026-10-08-language-support §2.5).
    if (tail && !atEnd) {
      const p = ed.getPosition();
      if (p) ed.setPosition(p, NAV_REVEAL_SOURCE);
    }
    onReseedRef.current?.();
  }, [doc, refusal, partial, tail]);

  useEffect(() => {
    editorRef.current?.updateOptions({ wordWrap: settings.wordWrap ? 'on' : 'off' });
  }, [settings.wordWrap]);

  useEffect(() => {
    const ed = editorRef.current;
    ed?.updateOptions({ readOnly: notice !== null });
    if (ed && notice !== null) silenceReadOnlyPopup(ed);
  }, [notice]);

  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize: settings.editorFontSize });
  }, [settings.editorFontSize]);

  useEffect(() => {
    editorRef.current?.updateOptions({ minimap: { enabled: minimap } });
  }, [minimap]);

  // Monaco resolves a keybinding at addAction time, so a rebind in Settings only reaches the
  // editor if the actions are disposed and re-registered — otherwise the old combo survives
  // until the tab is reopened. A combo monaco cannot express binds nothing here; app.tsx's
  // dispatcher still routes the action through the change-nav registry.
  useEffect(() => {
    if (!editor) return;
    const toBinding = (combo: string) => monacoKeybindingFor(combo, MONACO_KEY_TABLES);
    // Every keybinding here drops the chords an overridden nav row owns, so the global dispatch
    // rule wins them in every editor however registration interleaves (nav-keybindings spec §4).
    const keys = (bindings: number[]) => dropNavChords(bindings, settings.shortcuts, toBinding);
    const keysFor = (actionId: string): number[] => {
      const binding = toBinding(comboFor(actionId, settings.shortcuts));
      return keys(binding === null ? [] : [binding]);
    };
    const actions = [
      ...NAVIGATION.map((n) =>
        editor.addAction({
          id: `conduit.${n.id}`,
          label: n.label,
          keybindings: isNavOverridden(n.actionId, settings.shortcuts)
            ? []
            : keys(NAV_KEYBINDINGS[n.actionId] ?? []),
          run: () => void runNavCommand(editor, n.actionId),
        }),
      ),
      editor.addAction({
        id: 'agentdeck.saveFile',
        label: 'Save File',
        keybindings: keys([monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS]),
        run: () => void saveRef.current?.(),
      }),
      // Toggles the persisted setting; the wordWrap effect above propagates the new value to
      // every open editor via updateOptions.
      editor.addAction({
        id: 'agentdeck.toggleWordWrap',
        label: 'Toggle Word Wrap',
        keybindings: keysFor('toggleWordWrap'),
        run: () => update({ wordWrap: !wordWrapRef.current }),
      }),
      ...(settings.shortcuts.toggleWordWrap
        ? [
            editor.addAction({
              id: 'conduit.keepWordWrap',
              label: 'Keep Word Wrap',
              keybindings: keys([monaco.KeyMod.Alt | monaco.KeyCode.KeyZ]),
              run: () => editor.updateOptions({ wordWrap: wordWrapRef.current ? 'on' : 'off' }),
            }),
          ]
        : []),
      editor.addAction({
        id: 'agentdeck.nextChange',
        label: 'Go to Next Change',
        keybindings: keysFor('nextChange'),
        run: () => changesRef.current?.goToChange('next'),
      }),
      editor.addAction({
        id: 'agentdeck.prevChange',
        label: 'Go to Previous Change',
        keybindings: keysFor('prevChange'),
        run: () => changesRef.current?.goToChange('prev'),
      }),
      editor.addAction({
        // No keybinding: the editor is editable, so the peek is reached through the context
        // menu and the command palette rather than a key that would fight typing (§9).
        id: 'agentdeck.peekChange',
        label: 'Peek Change',
        run: (ed) => {
          const markers = markersRef.current;
          if (markers.length === 0) return;
          const line = ed.getPosition()?.lineNumber ?? 1;
          const at = markerIndexAtLine(markers, line);
          // Off a marker, take the next one down the file so the row is never inert.
          const i =
            at >= 0
              ? at
              : Math.max(
                  markers.findIndex((m) => m.startLine >= line),
                  0,
                );
          peekRef.current?.open(i);
        },
      }),
    ];
    return () => {
      for (const a of actions) a.dispose();
    };
  }, [editor, settings.shortcuts, update]);

  // Keyed on the path alone: the editor effect above also re-runs when the language, binary flag
  // or view-state id change; a flush must fire only when this path leaves the view (§2.2).
  useEffect(() => {
    return () => {
      fileSaves.trigger(doc.path, 'viewLeave');
    };
  }, [doc.path]);

  // Live reveal for an ALREADY-open doc: the onMount reveal won't re-run, so consume
  // the staged target here and center it. New-tab opens go through the onMount path.
  useEffect(() => {
    return subscribeReveal((path) => {
      const ed = editorRef.current;
      if (!ed) return;
      if (path !== canonicalPath(doc.path)) return;
      const pos = takeReveal(doc.path, group);
      if (!pos) return;
      if (tailRef.current) revealTail(ed, pos);
      else revealInEditor(ed, pos);
      ed.focus();
    });
  }, [doc.path, group]);

  // Drive the loading indicator so a slow (cold-worker) go-to-definition shows
  // progress instead of a frozen editor (E1).
  useEffect(() => {
    const sync = () => setResolving(gotoInflight.active());
    sync();
    return gotoInflight.subscribe(sync);
  }, []);

  // Re-theme on theme or code-block colour/opacity change (wishlist C3). Surface values are
  // passed straight in so they can't lag a render behind the provider's applyToDom effect,
  // but the syntax palette is read from the CSS vars — hence the rAF, which lets applyToDom
  // (a parent effect, so it runs after this one) put the new data-theme on <html> first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: palette is the re-theme trigger — the palette is read off <html>'s CSS vars, not from the value.
  useEffect(() => {
    if (!editorRef.current) return;
    const id = requestAnimationFrame(() => {
      monaco.editor.setTheme(
        ensureTheme({ surfaceColor: settings.surfaceColor, codeOpacity: settings.codeOpacity }),
      );
    });
    return () => cancelAnimationFrame(id);
  }, [palette, settings.surfaceColor, settings.codeOpacity]);

  useCodeFont(editorRef, settings.fontMono, settings.editorFontSize);

  const openNote = useCallback(
    (note: ReviewNote, line: number, root: string) =>
      setNoteTarget({ root, path: note.path, line, noteId: note.id }),
    [],
  );

  // The read-only mirror of Review notes: a glyph in the margin, its body as the hover, and a
  // click that lands the reviewer back on the thread (spec §2 Lane F).
  useNoteMarkers({
    editor,
    path: doc.path,
    onOpenNote: openNote,
  });

  const changes = useChangeMarkers({
    editor,
    path: doc.path,
    // A truncated buffer holds only the first 2 MB, so every line past the cut would read as a
    // deletion against the full HEAD blob.
    enabled: !doc.binary && !doc.truncated,
    palette,
    ignoreWhitespace: settings.reviewIgnoreWhitespace,
  });
  changesRef.current = changes;

  // Announcements the peek makes ("Staged hunk"), kept apart from the marker hook's own live
  // region so a navigation announcement and an op announcement cannot overwrite each other. A
  // read-only doc also says here, once, why typing does nothing — Monaco's own read-only popup is
  // gone for it (see silenceReadOnlyPopup).
  const [hunkAnnounce, setHunkAnnounce] = useState('');
  useEffect(() => {
    if (!editor || notice === null) return;
    const sub = editor.onDidAttemptReadOnlyEdit(() => {
      sub.dispose();
      setHunkAnnounce(notice);
    });
    return () => sub.dispose();
  }, [editor, notice]);

  const peek = usePeekZone({
    editor,
    markers: changes.markers,
    render: (index, total, close) => (
      <ChangePeek
        marker={changes.markers[index]}
        index={index}
        total={total}
        path={doc.path}
        untracked={changes.untracked}
        hashes={changes.hashes}
        onClose={close}
        onNext={() => peekRef.current?.next()}
        onPrev={() => peekRef.current?.prev()}
        onAnnounce={setHunkAnnounce}
      />
    ),
  });
  const peekRef = useRef(peek);
  peekRef.current = peek;
  const markersRef = useRef(changes.markers);
  markersRef.current = changes.markers;

  // Clicking a gutter marker opens the peek. Its own effect rather than a branch inside the
  // mount effect: `editor` is state, so this re-binds with a new instance without dragging the
  // 300-line mount effect along, and the two refs keep it from re-binding on every recompute.
  useEffect(() => {
    if (!editor) return;
    const sub = editor.onMouseDown((e) => {
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) return;
      const line = e.target.position?.lineNumber;
      if (line === undefined) return;
      const i = markerIndexAtLine(markersRef.current, line);
      if (i >= 0) peekRef.current?.open(i);
    });
    return () => sub.dispose();
  }, [editor]);

  useEffect(() => {
    return registerChangeNav(
      doc.path,
      {
        next: () => changes.goToChange('next'),
        prev: () => changes.goToChange('prev'),
        hasChanges: () => changes.markers.length > 0,
      },
      group,
    );
  }, [doc.path, changes, group]);

  // Image files (including SVG) bypass Monaco — ImageViewer handles them.
  if (doc.image || (doc.binary && doc.error?.includes('too large')))
    return <ImageViewer doc={doc} focusKey={focusAs} />;
  if (doc.binary) return <div className="viewer__notice">Binary file — no preview.</div>;
  return (
    <div
      className="viewer"
      data-resolving={resolving || undefined}
      // Capture phase intercepts Ctrl/Cmd +/-/0 zoom before Monaco's keybinding service.
      onKeyDownCapture={(e) => {
        const zoom = fontZoomTarget(settings.editorFontSize, e, settings.shortcuts);
        if (zoom !== null) {
          e.preventDefault();
          e.stopPropagation();
          update({ editorFontSize: zoom });
        }
      }}
    >
      {notice !== null && (
        <div className="viewer__banner" role="note">
          {notice}
        </div>
      )}
      {changes.state === 'degraded' && <div className="viewer__banner">{DEGRADED_HINT}</div>}
      {saveStatus?.phase === 'conflict' && (
        <SaveConflictBanner
          path={doc.path}
          name={baseName(doc.path)}
          conflict={saveStatus.conflict}
        />
      )}
      {saveStatus?.phase === 'failed' && (
        <div className="viewer__banner viewer__banner--error" role="alert">
          Could not save: {saveStatus.error}
        </div>
      )}
      <div className="viewer__monaco" ref={ref} />
      {peek.portal}
      {resolving && (
        <div className="viewer__loading" role="status" aria-live="polite">
          {/* Not "Resolving definition…": the same indicator now covers references,
              implementations and type definitions. */}
          Resolving…
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <div className="sr-only viewer__announce" role="status" aria-live="polite">
        {changes.announcement}
      </div>
      <div className="sr-only viewer__announce" role="status" aria-live="polite">
        {hunkAnnounce}
      </div>
    </div>
  );
}
