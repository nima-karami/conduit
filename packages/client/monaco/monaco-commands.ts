/**
 * Run one of Monaco's built-in editor commands and get a promise back.
 *
 * The navigation commands (`editor.action.goToLocations`, `editor.action.peekLocations`,
 * `editor.action.revealDefinition` and friends) live in the `CommandsRegistry`, not as editor
 * actions. So `editor.getAction(id)` returns null for every one of them and the obvious
 * `getAction(id).run()` silently does nothing. `editor.trigger(source, id, payload)` does
 * reach them, but it drops the command service's promise on the floor — and its single
 * payload slot cannot carry the five arguments the location commands take. Hence the command
 * service, directly.
 *
 * See docs/specs/archive/2026-08-07-editor-navigation-parity.md §3d and
 * docs/specs/archive/2026-08-21-goto-definition-flows.md contract 3.
 */

import type { editor as MonacoEditor } from 'monaco-editor';
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js';
import {
  CommandsRegistry,
  ICommandService,
} from 'monaco-editor/esm/vs/platform/commands/common/commands.js';

/**
 * `editor.action.goToLocations` / `editor.action.peekLocations` take the locations to show, so
 * they act on the editor named by their first argument rather than on the focused one.
 */
export function executeCommandWithArgs(commandId: string, ...args: unknown[]): Promise<unknown> {
  const commands = StandaloneServices.get(ICommandService);
  return Promise.resolve(commands.executeCommand(commandId, ...args));
}

/**
 * Runs an id on one editor, whether Monaco knows it as an action or as a command; `getAction` alone finds only the
 * former. False when it is neither. `dryRun` only asks.
 */
export function runEditorCommand(
  editor: MonacoEditor.ICodeEditor,
  id: string,
  { dryRun = false } = {},
): Promise<void> | false {
  const action = editor.getAction(id);
  if (!action && !CommandsRegistry.getCommand(id)) return false;
  if (dryRun) return Promise.resolve();
  if (action) return action.run();
  editor.focus();
  editor.trigger('menu', id, null);
  return Promise.resolve();
}

// Monaco's own cut and paste go through `document.execCommand`, which a page may not paste with.

/** False when the clipboard wouldn't take it; the text then stays. */
export async function cutSelection(editor: MonacoEditor.ICodeEditor): Promise<boolean> {
  const model = editor.getModel();
  const selections = editor.getSelections()?.filter((one) => !one.isEmpty());
  if (!model || !selections?.length) return true;
  const text = selections.map((one) => model.getValueInRange(one)).join(model.getEOL());
  const version = model.getVersionId();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return false;
  }
  // A browser may ask first. By then the editor can show another file, or this text elsewhere.
  if (editor.getModel() !== model || model.getVersionId() !== version) return true;
  editor.pushUndoStop();
  editor.executeEdits(
    'menu',
    selections.map((range) => ({ range, text: '' })),
  );
  editor.pushUndoStop();
  editor.focus();
  return true;
}

/** False when the clipboard may not be read. */
export async function pasteClipboard(editor: MonacoEditor.ICodeEditor): Promise<boolean> {
  const model = editor.getModel();
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return false;
  }
  if (editor.getModel() !== model) return true;
  editor.focus();
  editor.trigger('keyboard', 'paste', { text });
  return true;
}
