import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { PdfViewer } from '../../../webview/components/pdf-viewer';
import { pdfDoc } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/PDF viewer',
  component: PdfViewer,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div style={{ display: 'grid', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: { doc: pdfDoc },
} satisfies Meta<typeof PdfViewer>;
export default meta;

export const Report: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        const canvas = canvasElement.querySelector('canvas');
        if (!canvas || !canvas.width || !canvas.height)
          throw new Error('The report has no PDF canvas');
        const pixels = canvas
          .getContext('2d')
          ?.getImageData(0, 0, canvas.width, canvas.height).data;
        const hasInk = pixels?.some(
          (channel, index) => index % 4 === 0 && channel < 220 && pixels[index + 3] === 255,
        );
        expect(hasInk).toBe(true);
      },
      { timeout: 10_000 },
    );
  },
};

export const LoadError: StoryObj<typeof meta> = {
  args: { doc: { ...pdfDoc, pdf: undefined, error: 'The report exceeds the preview size limit.' } },
};
