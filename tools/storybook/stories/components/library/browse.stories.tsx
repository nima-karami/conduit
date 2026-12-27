import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import {
  Browse,
  type LibraryChoice,
} from '../../../../../packages/client/dashboard/library/browse';
import type { FolderMachine } from '../../../../../packages/client/dashboard/library/folder-machines';
import { LibraryStage } from '../../../fixtures/library';
import { createLibraryDemo } from '../../screens/dashboard/library-demo';

const nothing = () => {};
function Chosen() {
  const [choice, choose] = useState<LibraryChoice>({ path: '' });
  return <Browse choice={choice} choose={choose} open={nothing} erase={nothing} folder={nothing} />;
}

const meta = {
  title: 'Components/Library/Browse',
  component: Browse,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Files: Story = {
  render: () => (
    <LibraryStage>
      <Chosen />
    </LibraryStage>
  ),
};

const machine: FolderMachine = {
  id: 'Mac',
  calls: createLibraryDemo('NT5_01').bridge.machine,
  browse: { id: 'Mac', name: 'Studio Mac', form: 'full', mine: true, online: true, agents: [] },
};

const prefix = 'shop/Runbooks';

function folders(folder: NonNullable<FolderMachine['status']>['folders'][number], offline = false) {
  const on: FolderMachine = offline
    ? {
        ...machine,
        browse: machine.browse && { ...machine.browse, online: false, unavailable: 'Offline' },
        offlineFolders: [folder],
      }
    : {
        ...machine,
        status: { folders: [folder], imports: [], roles: [], unsent: 0, refused: [] },
      };
  return (
    <LibraryStage machines={[on]}>
      <Chosen />
    </LibraryStage>
  );
}

export const Connected: Story = {
  render: () => folders({ prefix, state: 'connected', conflicts: [] }),
};

export const Conflict: Story = {
  render: () => folders({ prefix, state: 'conflict', conflicts: ['deploy.md'] }),
};

export const LongNames: Story = {
  render: () =>
    folders({
      prefix: 'shop/Deployment runbooks and continuity procedures for regional infrastructure',
      state: 'conflict',
      conflicts: ['production deployment recovery procedures and escalation contacts.md'],
    }),
};

export const OfflineMachine: Story = {
  render: () => folders({ prefix, state: 'conflict', conflicts: ['deploy.md'] }, true),
};
