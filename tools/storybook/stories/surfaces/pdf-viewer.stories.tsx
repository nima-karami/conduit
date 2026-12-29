import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, spyOn, userEvent, waitFor } from 'storybook/test';
import { PdfDocument } from '../../../../packages/client/pdf/pdf-document';
import { PdfViewer } from '../../../../packages/client/pdf/pdf-viewer';
import { ViewerLifecycle } from '../../fixtures/viewer-lifecycle';
import { pdfDoc } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/PDF viewer',
  component: PdfViewer,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="termwrap" style={{ height: '100vh' }}>
        <div className="docpanel">
          <div className="docpanel__body">
            <ViewerLifecycle>
              <Story />
            </ViewerLifecycle>
          </div>
        </div>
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
        if (!canvas?.width || !canvas.height) throw new Error('The report has no PDF canvas');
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

const loadingPdf = {
  ...pdfDoc.pdf,
  dataUrl: pdfDoc.pdf.dataUrl.replace(';base64,', ';name=loading-report.pdf;base64,'),
};

export const Loading: StoryObj<typeof meta> = {
  args: { doc: { ...pdfDoc, pdf: loadingPdf } },
  beforeEach: () => {
    const load = PdfDocument.load;
    // The fixture holds this document at the load boundary without changing the worker.
    const pending = new Promise<PdfDocument>(() => {});
    const mock = spyOn(PdfDocument, 'load').mockImplementation((dataUrl) =>
      dataUrl === loadingPdf.dataUrl ? pending : load(dataUrl),
    );
    return () => mock.mockRestore();
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText('Loading PDF…', undefined, { timeout: 3000 }),
    ).toBeVisible();
  },
};

const corruptPdf = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>';

export const Corrupt: StoryObj<typeof meta> = {
  args: {
    doc: {
      ...pdfDoc,
      pdf: {
        dataUrl: `data:application/pdf;base64,${btoa(corruptPdf)}`,
        bytes: corruptPdf.length,
      },
    },
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/could not be opened/)).toBeVisible();
  },
};

export const FindInReport: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Find$/ }));
    await expect(await canvas.findByRole('textbox', { name: 'Find in document' })).toBeVisible();
  },
};

export const ReportOutline: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Toggle sidebar' }));
    await expect(await canvas.findByRole('button', { name: 'Harvest report' })).toBeVisible();
  },
};

export const PageThumbnails: StoryObj<typeof meta> = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Toggle sidebar' }));
    await userEvent.click(await canvas.findByRole('tab', { name: 'Thumbnails' }));
    await waitFor(() => expect(canvasElement.querySelector('.pdfview__thumb')).toBeVisible());
  },
};
