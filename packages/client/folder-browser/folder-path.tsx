import { ChevronUp } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef } from 'react';
import { IconFolder, IconPencil, IconSearch } from '../icons';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { FOLDER_STR } from './folder-browser-strings';
import { type Crumb, crumbsOf } from './folder-crumbs';

/** Deeper paths keep the first folder and the last ones; the ones between fold into one step. */
const CRUMBS_MAX = 4;

export type FieldKind = 'path' | 'search' | 'create';
const FIELD_LABEL: Record<FieldKind, string> = {
  path: FOLDER_STR.pathField,
  search: FOLDER_STR.search,
  create: FOLDER_STR.newFolderName,
};

export function FolderPath({
  at,
  onOpen,
  onUp,
  onEdit,
}: {
  at: { path: string; parent: string | null; home: string; roots: readonly string[] } | null;
  onOpen: (path: string) => void;
  onUp: () => void;
  onEdit: () => void;
}) {
  const crumbs = at ? crumbsOf(at) : [];
  const folded = crumbs.length > CRUMBS_MAX ? crumbs[crumbs.length - CRUMBS_MAX + 1] : null;
  const steps: Crumb[] = folded
    ? [crumbs[0], { label: '…', path: folded.path }, ...crumbs.slice(-(CRUMBS_MAX - 2))]
    : crumbs;
  const last = steps.at(-1);
  return (
    <div className="fb-path">
      <button
        type="button"
        className="iconbtn fb-path__up"
        aria-label={FOLDER_STR.up}
        title={FOLDER_STR.up}
        // Not `disabled`: a button that turns itself off at the top would drop the focus it holds.
        aria-disabled={!at?.parent}
        onClick={onUp}
      >
        <ChevronUp size={15} aria-hidden />
      </button>
      <div className="fb-path__crumbs">
        {steps.map((step) => (
          <Fragment key={step.path}>
            {step !== steps[0] && (
              <span className="fb-path__slash" aria-hidden>
                /
              </span>
            )}
            {step === last ? (
              <span
                className="fb-path__here"
                aria-current="location"
                title={step.path}
                onClick={onEdit}
              >
                {step.label}
              </span>
            ) : (
              <button
                type="button"
                className="fb-path__crumb"
                title={step.path}
                onClick={() => onOpen(step.path)}
              >
                {step.label}
              </button>
            )}
          </Fragment>
        ))}
      </div>
      {at && (
        <button
          type="button"
          className="iconbtn fb-path__edit"
          aria-label={FOLDER_STR.editPath}
          title={FOLDER_STR.editPath}
          onClick={onEdit}
        >
          <IconPencil size={13} />
        </button>
      )}
    </div>
  );
}

/** Takes the path's place while the person types, so nothing below it moves. */
export function FolderField({
  kind,
  value,
  onChange,
  onEnter,
  onClose,
}: {
  kind: FieldKind;
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useOverlayEntry('popover', onClose);
  useLayoutEffect(() => {
    const input = ref.current;
    input?.focus();
    // A typed `/` or `~` begins a path; a path that was already there is ready to be replaced.
    if (kind === 'path' && input && input.value.length > 1) input.select();
  }, [kind]);
  return (
    <div className="fb-path fb-path--field">
      <span className="fb-path__icon" aria-hidden>
        {kind === 'search' ? <IconSearch size={15} /> : <IconFolder size={15} />}
      </span>
      <input
        ref={ref}
        className="fb-path__input"
        aria-label={FIELD_LABEL[kind]}
        dir={kind === 'path' ? 'ltr' : 'auto'}
        spellCheck={false}
        autoComplete="off"
        enterKeyHint={kind === 'search' ? 'search' : 'go'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          onEnter();
        }}
      />
    </div>
  );
}
