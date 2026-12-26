import { ChevronLeft, MessageSquare, MoreHorizontal } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, useRef } from 'react';
import { IconBranch, IconDoc, IconTerminal } from '../icons';
import { RenameInput } from '../sessions/session-card';
import type { PhoneTab } from './seams';

const TABS = [
  { id: 'terminal', label: 'Terminal', Icon: IconTerminal },
  { id: 'files', label: 'Files', Icon: IconDoc },
  { id: 'changes', label: 'Changes', Icon: IconBranch },
  { id: 'messages', label: 'Messages', Icon: MessageSquare },
] as const;

export function CompactEditorHeader({
  tab,
  name,
  machine,
  changes,
  back,
  pick,
  menu,
  rename,
}: {
  tab?: PhoneTab;
  name: string;
  machine: string | null;
  changes: number | undefined;
  back(): void;
  pick(tab: PhoneTab): void;
  rename?: (draft: string | null) => void;
  menu?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const tabs = useRef<HTMLDivElement>(null);
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = TABS.length - 1;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : event.key === 'ArrowLeft'
            ? (index + last) % TABS.length
            : event.key === 'ArrowRight'
              ? (index + 1) % TABS.length
              : -1;
    if (next < 0) return;
    event.preventDefault();
    pick(TABS[next].id);
    tabs.current?.querySelectorAll('button')[next]?.focus();
  }
  return (
    <header className="compact-editor">
      <div className="compact-editor__heading">
        <button type="button" aria-label="Back" title="Back" onClick={back}>
          <ChevronLeft aria-hidden size={22} />
        </button>
        <div className="compact-editor__agent">
          {rename ? (
            <RenameInput
              name={name}
              label={`Rename ${name}`}
              className="compact-editor__rename"
              onEnd={rename}
            />
          ) : (
            <bdi>{name}</bdi>
          )}
          {machine && <small>{machine}</small>}
        </div>
        {menu && (
          <button type="button" aria-label="Agent actions" title="Agent actions" onClick={menu}>
            <MoreHorizontal aria-hidden size={20} />
          </button>
        )}
      </div>
      {tab && (
        <div ref={tabs} className="compact-editor__tabs" role="tablist" aria-label="Agent views">
          {TABS.map(({ id, label, Icon }, index) => (
            <button
              key={id}
              type="button"
              id={`compact-tab-${id}`}
              role="tab"
              aria-label={
                id === 'changes' && changes !== undefined ? `${label} (${changes})` : label
              }
              title={label}
              aria-controls={id === 'terminal' ? 'compact-terminal' : 'compact-explorer'}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => pick(id)}
              onKeyDown={(event) => navigate(event, index)}
            >
              <Icon aria-hidden size={19} />
              {id === 'changes' && changes !== undefined && <span aria-hidden>{changes}</span>}
            </button>
          ))}
        </div>
      )}
    </header>
  );
}
