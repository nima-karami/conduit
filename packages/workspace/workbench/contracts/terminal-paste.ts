export type TerminalPasteTarget = { sessionId: string };
export type TerminalPastePayload =
  | { kind: 'clipboard' }
  | { kind: 'drop'; files: { name: string; data: ArrayBuffer }[] };
export type TerminalPasteResult =
  | { kind: 'text'; text: string }
  | { kind: 'paths'; paths: string[]; windows: boolean; cleanupId?: string }
  | { kind: 'none' }
  | { kind: 'error'; message: string };
