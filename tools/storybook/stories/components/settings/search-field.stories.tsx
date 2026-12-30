import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect } from 'react';
import { fn } from 'storybook/test';
import {
  SettingsSearchField,
  SettingsSearchResults,
  useSettingsSearch,
} from '../../../../../packages/client/settings/settings-search';

function Searching({ words }: { words: string }) {
  const search = useSettingsSearch(
    {
      desktop: true,
      browser: false,
      mac: true,
      phone: false,
      signedIn: false,
      signedOut: true,
      machine: { kind: 'local' },
    },
    fn(),
  );
  const { setQuery } = search;
  useEffect(() => setQuery(words), [words, setQuery]);
  return (
    <>
      <SettingsSearchField search={search} />
      <SettingsSearchResults search={search} />
    </>
  );
}

const meta = {
  title: 'Components/Settings/Search field',
  component: SettingsSearchField,
} satisfies Meta<typeof SettingsSearchField>;
export default meta;

type Story = StoryObj<typeof Searching>;
export const Matches: Story = { render: () => <Searching words="mo" /> };
export const NothingMatches: Story = { render: () => <Searching words="zebra" /> };
