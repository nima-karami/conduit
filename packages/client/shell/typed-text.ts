const FIELDS = 'textarea, input:not([role="combobox"], [type="search"])';
/** An input outside these is a search or a setting that is saved while it is typed. */
const FORMS = '[role="dialog"], [role="alertdialog"], form';
/** They catch keys in a field of their own; what was typed there is sent or tracked as a file. */
const EDITORS = '.xterm, .monaco-editor';
const EDITABLE =
  '[contenteditable="true" i], [contenteditable="plaintext-only" i], [contenteditable=""]';

function editableHost(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement) || target.closest(EDITORS)) return null;
  const host = target.closest<HTMLElement>('[contenteditable]');
  return host?.matches(EDITABLE) ? host : null;
}

/** Tells whether something a person typed is still in its field: not sent, not saved, not cleared. */
export function watchTypedText(): { waiting(): boolean; stop(): void } {
  const typed = new Set<HTMLInputElement | HTMLTextAreaElement>();
  const composing = new Set<HTMLElement>();
  const onCompositionUpdate = ({ target, data }: CompositionEvent) => {
    const host = editableHost(target);
    if (!host) return;
    if (data) composing.add(host);
    else composing.delete(host);
  };
  const onCompositionEnd = ({ target }: CompositionEvent) => {
    const host = editableHost(target);
    if (host) composing.delete(host);
  };
  const onInput = (event: Event) => {
    const { target } = event;
    if (event instanceof InputEvent && event.isComposing && event.data) {
      const host = editableHost(target);
      if (host) composing.add(host);
    }
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    if (!target.matches(FIELDS) || target.closest(EDITORS)) return;
    if (target instanceof HTMLTextAreaElement || target.closest(FORMS)) typed.add(target);
  };
  // The editor can guard the draft once the IME has committed it to the document.
  document.addEventListener('compositionupdate', onCompositionUpdate, true);
  document.addEventListener('compositionend', onCompositionEnd, true);
  document.addEventListener('input', onInput, true);
  return {
    waiting() {
      for (const field of typed) if (!field.isConnected || !field.value.trim()) typed.delete(field);
      for (const editor of composing)
        if (!editor.isConnected || !editor.matches(EDITABLE)) composing.delete(editor);
      return typed.size > 0 || composing.size > 0;
    },
    stop() {
      document.removeEventListener('compositionupdate', onCompositionUpdate, true);
      document.removeEventListener('compositionend', onCompositionEnd, true);
      document.removeEventListener('input', onInput, true);
    },
  };
}
