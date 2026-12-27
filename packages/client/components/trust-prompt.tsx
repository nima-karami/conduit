// The Workspace Trust question, in the editor area — non-modal, so editing carries on while it
// waits. The host raised it and owns the answer; this only reports which button was pressed, by
// the host's prompt id (docs/specs/archive/2026-09-23-workspace-trust.md §3–§4).

import type { LspTrustChoice } from '@conduit/workspace/lsp-protocol';
import { Fragment, type MouseEvent, useEffect, useRef } from 'react';
import { lspInvoke } from '../bridge';
import { groupPanel } from '../editor/group-surfaces';
import {
  setTrustFocusTarget,
  useLspTrust,
  useTrustFocusTarget,
} from '../language-tools/lsp-status';
import { useSurface } from '../motion/surfaces';

export function TrustPrompt() {
  const { prompt } = useLspTrust();
  // A prompt that appears unasked (a server wanted to start) must not pull the caret out of the
  // editor; only the prompt the user asked for takes focus, once.
  const focusTarget = useTrustFocusTarget();
  const trustRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!prompt || prompt.id !== focusTarget || !trustRef.current) return;
    trustRef.current.focus();
    setTrustFocusTarget(null);
  }, [prompt, focusTarget]);

  const panel = useRef<HTMLElement>(null);
  // Part of the page, so it comes out of the group it stands over.
  useSurface(panel, { id: 'trust-prompt', layer: 'page', home: groupPanel(1).id });

  if (!prompt) return null;
  const answer = (press: MouseEvent, choice: LspTrustChoice) => {
    // The second click of a double-click can land on the next question.
    if (press.detail > 1) return;
    void lspInvoke({ type: 'lsp:trustAnswer', promptId: prompt.id, choice });
  };
  const titleId = `trust-title-${prompt.id}`;
  return (
    <section
      ref={panel}
      className="trust-prompt"
      role="dialog"
      aria-modal="false"
      aria-live="polite"
      aria-labelledby={titleId}
    >
      <div className="trust-prompt__body">
        <h2 id={titleId} className="trust-prompt__title">
          Do you trust the authors of the files in this folder?
        </h2>
        <p className="trust-prompt__folder">{prompt.folder}</p>
        {prompt.real && <p className="trust-prompt__folder">{prompt.real}</p>}
        <p className="trust-prompt__why">
          {prompt.displayName} navigation runs tools from this project. Trusting it lets each of
          these run:
          {prompt.runsTools.map((tools) => (
            <Fragment key={tools}>
              <br />
              <span className="trust-prompt__tool">{tools}</span>
            </Fragment>
          ))}
        </p>
      </div>
      {/* Keyed, so that a focused button doesn't stay under the finger for the next question. */}
      <div key={prompt.id} className="trust-prompt__actions">
        <button
          ref={trustRef}
          type="button"
          className="btn btn--primary btn--sm"
          onClick={(e) => answer(e, 'trust')}
        >
          Trust
        </button>
        {/* The host offers no parent when it would be a drive root or the home folder. */}
        {prompt.parent && (
          <button
            type="button"
            className="btn trust-prompt__parent"
            onClick={(e) => answer(e, 'trustParent')}
          >
            Trust Parent Folder: <span className="trust-prompt__path">{prompt.parent}</span>
          </button>
        )}
        <button
          type="button"
          className="btn btn--sm"
          title="Stay in Restricted Mode: no language server runs here"
          onClick={(e) => answer(e, 'deny')}
        >
          Don’t Trust
        </button>
      </div>
    </section>
  );
}
