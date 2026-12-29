export function publishPreview(
  preview: { version: string; commit: string; files: string[]; notes: string },
  gh?: (args: string[]) => string,
): void;
