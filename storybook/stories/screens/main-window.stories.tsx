import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { connected, stateMessage } from '../../fixtures/base';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Main window',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;

export default meta;

export const Populated = screenStory('main-window/populated', {
  host: {
    on: {
      ready(_, emit) {
        emit(stateMessage());
        emit(connected());
      },
    },
  },
  settled: '.xterm-screen',
});
