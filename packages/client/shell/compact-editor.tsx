import { ChevronLeft, MessageSquare, MoreHorizontal } from 'lucide-react';
import type { MouseEvent } from 'react';
import { Segmented } from '../components/segmented';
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
        <Segmented
          variant="tabs"
          fullWidth
          className="compact-editor__tabs"
          label="Agent views"
          value={tab}
          options={TABS.map(({ id, label, Icon }) => ({
            id,
            label,
            icon: <Icon aria-hidden size={19} />,
            iconOnly: true,
            count: id === 'changes' ? changes : undefined,
            tabId: `compact-tab-${id}`,
            controls: id === 'terminal' ? 'compact-terminal' : 'compact-explorer',
          }))}
          onChange={pick}
        />
      )}
    </header>
  );
}
