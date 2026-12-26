import type { FileContentDTO } from '../../../packages/workspace/protocol';
import { demoHome, LONG_TEXT } from './base';

export const markdownDoc: FileContentDTO = {
  path: `${demoHome}/orchard/README.md`,
  language: 'markdown',
  binary: false,
  truncated: false,
  content: `# Orchard release checklist

Confirm the inventory export and review the change summary.

## Before release

- Review the generated catalogue.
- Check that the preview shows the latest harvest.

## After release

Record the export date in the release log.
`,
};

export const longMarkdownDoc: FileContentDTO = {
  ...markdownDoc,
  content: `# ${LONG_TEXT}\n\n${LONG_TEXT}`,
};

export const diagramSource = `flowchart LR
    A[Collect harvest totals] --> B{Inventory balanced?}
    B -->|Yes| C[Publish catalogue]
    B -->|No| D[Recount crates]
    D --> A
`;

export const planBody = `# Orchard release

Review the catalogue before publishing.

- [x] Collect harvest totals
- [ ] Reconcile the packing list
- [ ] Publish the catalogue
`;

function pdfFixture() {
  const content =
    '0.15 0.35 0.23 rg 36 136 248 12 re f\nBT /F1 22 Tf 36 96 Td (Orchard harvest report) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Outlines /First 7 0 R /Last 7 0 R /Count 1 >>',
    '<< /Title (Harvest report) /Parent 6 0 R /Dest [3 0 R /Fit] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { dataUrl: `data:application/pdf;base64,${btoa(pdf)}`, bytes: pdf.length };
}

export const pdfDoc = {
  path: `${demoHome}/orchard/harvest-report.pdf`,
  content: '',
  language: 'plaintext',
  binary: true,
  truncated: false,
  pdf: pdfFixture(),
} satisfies FileContentDTO;
