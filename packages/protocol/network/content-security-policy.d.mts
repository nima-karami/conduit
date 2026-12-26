export function clientPolicy(): string;
export function clientPolicy(origin: string, previewSuffix: string): string;
export function previewBootstrapPolicy(origin?: string): string;
export function previewPagePolicy(development?: boolean): string;
