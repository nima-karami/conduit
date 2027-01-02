import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ReviewChanges } from '../../../../../packages/client/permissions/review-changes';

const meta = {
  component: ReviewChanges,
  title: 'Components/Permissions/Review changes',
  args: {
    review: {
      ok: true,
      editToken: 'current',
      digest: 'reviewed',
      consequences: ['agents_lose_access'],
      accessLosses: ['s1'],
      nativeChanges: [],
      before: { profiles: [], assignments: [] },
      after: { profiles: [], assignments: [] },
      comparison: { ok: false, error: 'unavailable' },
    },
    items: [
      { id: 's1', title: 'Payment tests', before: 'Worker', after: 'Reviewer', changed: false },
    ],
    sessionName: () => 'Payment tests',
    pending: false,
    onBack: fn(),
    onApply: fn(),
    relaunch: false,
  },
} satisfies Meta<typeof ReviewChanges>;
export default meta;

export const Review: StoryObj<typeof meta> = {};
export const Relaunch: StoryObj<typeof meta> = { args: { relaunch: true } };
