import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { PlanEditor } from '../../../webview/components/plan-editor';
import { LONG_TEXT } from '../../fixtures/base';
import { planBody } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Plan editor',
  component: PlanEditor,
  args: {
    body: planBody,
    agentChanged: new Set<string>(),
    readOnly: false,
    fileReadOnly: false,
    onBody: fn(),
    onBodyRefused: fn(),
    onDirty: fn(),
    onBlockFocus: fn(),
  },
} satisfies Meta<typeof PlanEditor>;
export default meta;

export const Editing: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        expect(canvasElement.querySelector('.ProseMirror[contenteditable="true"]')).toBeVisible();
      },
      { timeout: 10_000 },
    );
  },
};
export const ReadOnly: StoryObj<typeof meta> = { args: { readOnly: true, fileReadOnly: true } };
export const LongText: StoryObj<typeof meta> = {
  args: { body: `# Orchard release\n\n${LONG_TEXT}` },
};
export const Empty: StoryObj<typeof meta> = { args: { body: '' } };
