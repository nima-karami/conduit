import type { Meta, StoryObj } from '@storybook/react-vite';
import { FileTypeIcon } from '../../../../packages/client/files/file-icons';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/FileTypeIcon',
  component: FileTypeIcon,
  parameters: { layout: 'centered' },
  args: { name: 'navigation.ts', pack: 'colored' },
} satisfies Meta<typeof FileTypeIcon>;

export default meta;

type Story = StoryObj<typeof meta>;

const sampleFiles = [
  'navigation.ts',
  'workspace.json',
  'README.md',
  'theme.css',
  'index.html',
  'diagram.png',
  'bootstrap.sh',
  'settings.toml',
  'review.pdf',
  'package-lock.json',
  'LICENSE',
];

export const Colored: Story = {};
export const Minimal: Story = { args: { pack: 'minimal' } };
export const Hidden: Story = { args: { pack: 'none' } };
export const LongName: Story = { args: { name: `${LONG_TEXT}.md` } };
export const FileKinds: Story = {
  render: (args) => (
    <ul>
      {sampleFiles.map((name) => (
        <li key={name}>
          <FileTypeIcon {...args} name={name} /> {name}
        </li>
      ))}
    </ul>
  ),
};
