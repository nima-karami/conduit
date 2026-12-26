/**
 * Show one navigation outcome where the user is already looking.
 *
 * See docs/specs/archive/2026-08-21-goto-definition-flows.md contract 3.
 */

import type * as monaco from 'monaco-editor';
import type { NavMessage } from '../navigation/nav-outcome';
import { getToastsSnapshot, pushToast } from '../overlays/toast-store';

/** Monaco's inline message contribution — the widget its own Go to Definition uses. Reached
 *  by id because the class isn't exported from the public entry. */
const MESSAGE_CONTROLLER_ID = 'editor.contrib.messageController';

interface MessageController extends monaco.editor.IEditorContribution {
  showMessage(message: string, position: monaco.IPosition): void;
  closeMessage(): void;
}

/**
 * Take down an inline message the navigation has since superseded.
 *
 * The in-flight "Resolving 'x'…" note is the only one with a successor that says nothing: a
 * navigation that lands reports itself by MOVING, so without this the transient note is left
 * standing as the final word on a lookup that actually succeeded.
 */
export function clearNavMessage(editor: monaco.editor.ICodeEditor): void {
  try {
    const controller = editor.getContribution<MessageController>(MESSAGE_CONTROLLER_ID);
    if (controller && typeof controller.closeMessage === 'function') controller.closeMessage();
  } catch {
    // Disposed mid-navigation — there is no widget left to close.
  }
}

export function showNavMessage(editor: monaco.editor.ICodeEditor, message: NavMessage): void {
  if (message.channel === 'inline') {
    try {
      const position = editor.getPosition();
      const controller = editor.getContribution<MessageController>(MESSAGE_CONTROLLER_ID);
      if (position && controller && typeof controller.showMessage === 'function') {
        controller.showMessage(
          message.code ? `${message.text} ${message.code}` : message.text,
          position,
        );
        return;
      }
    } catch {
      // An editor disposed mid-navigation (its tab closed under it) has no widget left to host
      // the note. Fall through to the toast rather than lose the outcome — the point of this
      // module is that a navigation is never silent.
    }
  }
  // Repeated F12 on a language whose server is missing must not stack identical toasts (spec
  // 2026-09-22-language-server-go §3.3).
  if (getToastsSnapshot().some((t) => t.message === message.text && t.code === message.code)) {
    return;
  }
  pushToast({
    message: message.text,
    ...(message.code ? { code: message.code } : {}),
    variant: message.variant,
    ...(message.action ? { action: message.action } : {}),
  });
}
