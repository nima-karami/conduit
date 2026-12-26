import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { demoActiveSessionId } from '../../../fixtures/base';
import { editorHtml, editorWebUrl } from '../../../fixtures/editor';
import { workHost } from '../../../fixtures/screens-work';
import { observeStoryGuests } from '../../../fixtures/webview-guest';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Document web',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

function openWeb(state: 'loaded' | 'loading' | 'failed') {
  return async (page: HTMLElement) => {
    const dispose = observeStoryGuests(page, () => {
      if (state === 'loaded')
        return { state, title: 'Orchard catalogue', html: editorHtml.content };
      if (state === 'failed')
        return { state, errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED' };
      return { state };
    });
    page.ownerDocument.defaultView?.addEventListener('pagehide', dispose, { once: true });
    await waitFor(
      () =>
        expect(
          window.__terms?.[demoActiveSessionId]?.buffer.active.getLine(2)?.translateToString(true),
        ).toBe('README.md'),
      { timeout: 10_000 },
    );
    const ui = within(page);
    await userEvent.click(
      await ui.findByRole('button', { name: /Search sessions, agents, files$/ }),
    );
    const search = await ui.findByPlaceholderText(/Search files & sessions/);
    await userEvent.type(search, '>browser');
    await userEvent.click(
      await ui.findByText(
        (_, element) =>
          element?.matches('.palette__title') === true && element.textContent === 'Open web page…',
      ),
    );
    const input = await ui.findByPlaceholderText(/example.com.*localhost:5173/);
    await userEvent.type(input, editorWebUrl);
    await expect(input).toHaveValue(editorWebUrl);
    await userEvent.click(ui.getByRole('button', { name: /^Open$/ }));
  };
}

export const Populated = screenStory('document-web/populated', {
  host: workHost(),
  open: [openWeb('loaded')],
  settled: '.webview:has(button[title="Reload"]) iframe[title="Orchard catalogue"]',
});

export const Loading = screenStory('document-web/loading', {
  host: workHost(),
  open: [openWeb('loading')],
  settled: '.webview__btn[title="Stop"]',
});

export const Missing = screenStory('document-web/missing', {
  host: workHost(),
  open: [openWeb('failed')],
  settled: '.webview__error',
});
