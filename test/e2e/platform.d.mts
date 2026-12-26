// Only the surface unit tests import; the module is plain JS.
export function e2ePlatformSupported(platform?: string): boolean;
export const EXIT_NOT_RUN: number;
export function isMacScenario(name: string): boolean;
export function notRunReason(name: string, platform?: string): string | null;
export function notRunOutcome(
  name: string,
  o?: { platform?: string; underRunner?: boolean },
): { code: number; message: string } | null;
export function platformSelection(o: {
  names: string[];
  everything: boolean;
  ci: boolean;
  platform?: string;
}): { names: string[] } | { exit: number; message: string };
export function defaultShellAgent(platform?: string): 'shell:cmd' | 'shell:bash';
export function parseSttySize(text: string): { rows: number; cols: number } | null;
export function windowsOnlySkipMessage(
  name: string,
  reason: string,
  platform?: string,
): string | null;
export function uriPathKey(p: string, platform?: string): string;
export function shellPromptPattern(platform?: string): RegExp;
export function isShellPromptLine(line: string, platform?: string): boolean;
export function revealLabel(platform?: string): string;
export function profileRoot(): string;
