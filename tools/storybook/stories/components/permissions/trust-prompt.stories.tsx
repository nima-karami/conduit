import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect } from 'react';
import { expect, waitFor } from 'storybook/test';
import { TrustPrompt } from '../../../../../packages/client/components/trust-prompt';
import {
  initLspClient,
  requestTrust,
} from '../../../../../packages/client/language-tools/lsp-sync';
import type { LspTrustPrompt } from '../../../../../packages/workspace/lsp/lsp-protocol';
import { demoHome, LONG_TEXT } from '../../../fixtures/base';
import type { HostBridge, StoryHostSpec } from '../../../host/story-host';

const prompt: LspTrustPrompt = {
  id: 'orchard-catalogue-trust',
  folder: `${demoHome}/catalogue`,
  parent: demoHome,
  languageId: 'go',
  displayName: 'Go',
  runsTools: ['gopls', 'go list'],
};
function trustHost(value: LspTrustPrompt): StoryHostSpec {
  const lsp: HostBridge['lsp'] = (message) => {
    switch (message.type) {
      case 'lsp:statusSnapshot':
        return Promise.resolve({ servers: [], languages: [] });
      case 'lsp:trustState':
        return Promise.resolve({ trusted: [], prompt: value });
      case 'lsp:trustRequest':
        return Promise.resolve({ ok: true, promptId: value.id });
      default:
        throw new Error(`Unexpected language server request: ${message.type}`);
    }
  };
  return { bridge: { lsp } };
}
const meta = {
  component: TrustPrompt,
  title: 'Components/Permissions/Trust prompt',
  parameters: { host: trustHost(prompt) },
  decorators: [
    function WithLspClient(Story) {
      useEffect(initLspClient, []);
      return <Story />;
    },
  ],
} satisfies Meta<typeof TrustPrompt>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Disclosed: Story = {
  play: async ({ canvas }) => expect(await canvas.findByRole('dialog')).toBeVisible(),
};
export const WithoutParent: Story = {
  parameters: { host: trustHost({ ...prompt, parent: null }) },
};
export const Linked: Story = {
  parameters: {
    host: trustHost({ ...prompt, real: '/srv/orchard/catalogue', parent: null }),
  },
};
export const LongPath: Story = {
  parameters: { host: trustHost({ ...prompt, folder: `${demoHome}/${LONG_TEXT}/catalogue` }) },
};
export const RequestedFocus: Story = {
  play: async ({ canvas }) => {
    const button = await canvas.findByRole('button', { name: /^Trust$/ });
    await requestTrust(`${prompt.folder}/main.go`, prompt.languageId);
    await waitFor(() => expect(button).toHaveFocus());
  },
};
