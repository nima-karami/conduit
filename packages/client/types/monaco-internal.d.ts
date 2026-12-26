/**
 * Monaco's ESM worker internals, used to extend its TypeScript worker with the two language
 * features it doesn't expose (type definition + implementation — see
 * docs/specs/archive/2026-08-07-editor-navigation-parity.md §3e). The `.js` files ship no
 * declarations, so their shape is declared once here rather than silenced at each import.
 *
 * Only the members Conduit actually calls are declared. The structural span/definition types
 * mirror TypeScript's own; they're spelled out locally so the webview program doesn't have to
 * pull in the whole `typescript` package for two fields.
 */

declare module 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js' {
  /** Service identifiers are opaque here — only `get` is used, and only with the decorators
   *  imported from the corresponding platform module. */
  export namespace StandaloneServices {
    function get<T>(id: ServiceIdentifier<T>): T;
  }
  export interface ServiceIdentifier<T> {
    readonly _marker?: T;
  }
}

declare module 'monaco-editor/esm/vs/platform/commands/common/commands.js' {
  import type { ServiceIdentifier } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js';
  export interface CommandService {
    executeCommand(commandId: string, ...args: unknown[]): Promise<unknown>;
  }
  export const ICommandService: ServiceIdentifier<CommandService>;
  export const CommandsRegistry: { getCommand(id: string): unknown };
}

/** Monaco's URI implementation on its own, without the editor barrel's DOM dependencies —
 *  which is what makes `Uri` testable under vitest's node environment. */
declare module 'monaco-editor/esm/vs/base/common/uri.js' {
  import type { Uri } from 'monaco-editor';
  export const URI: typeof Uri;
}

declare module 'monaco-editor/esm/vs/common/initialize.js' {
  export function initialize(factory: (ctx: unknown, createData: unknown) => unknown): void;
}

declare module 'monaco-editor/esm/vs/language/typescript/tsWorker.js' {
  export interface TsTextSpan {
    start: number;
    length: number;
  }
  export interface TsDefinitionInfo {
    fileName: string;
    textSpan: TsTextSpan;
    name?: string;
    kind?: string;
    containerName?: string;
  }
  export interface TsReferenceEntry {
    fileName: string;
    textSpan: TsTextSpan;
    isWriteAccess?: boolean;
    isDefinition?: boolean;
  }
  /** What `TypeScriptWorker.clearFiles` leaves of a `ts.Diagnostic` — only the members read
   *  here. The SPAN is what matters; the message text is localized and never parsed. */
  export interface TsDiagnostic {
    code: number;
    start?: number;
    length?: number;
    messageText?: unknown;
  }
  /** One entry of the worker's extraLib map, keyed by the file's URI string. */
  export interface TsExtraLib {
    content: string;
    version: number;
  }
  /** What the worker returns for one navigation. */
  export interface TsNavAnswer {
    entries: TsDefinitionInfo[] | undefined;
    /** The type-check of the file a miss came from; absent when the answer needed none. */
    diagnostics?: TsDiagnostic[];
  }
  /** The slice of `ts.LanguageService` the extra worker methods delegate to. */
  export interface TsLanguageService {
    getTypeDefinitionAtPosition(fileName: string, position: number): TsDefinitionInfo[] | undefined;
    getImplementationAtPosition(fileName: string, position: number): TsDefinitionInfo[] | undefined;
  }
  export class TypeScriptWorker {
    constructor(ctx: unknown, createData: unknown);
    protected _languageService: TsLanguageService;
    /** Replaced wholesale by `updateExtraLibs`, never mutated in place. */
    protected _extraLibs: Record<string, TsExtraLib>;
    /** The single lookup `readFile`, `fileExists` and `getScriptSnapshot` all go through. */
    protected _getScriptText(fileName: string): string | undefined;
    /** The synced copy of an open model, if there is one. */
    protected _getModel(fileName: string): object | null;
    getScriptVersion(fileName: string): string;
    /** monaco's own suffix→ScriptKind switch; `.mts`/`.cts` fall through it. */
    getScriptKind(fileName: string): number;
    getDefinitionAtPosition(
      fileName: string,
      position: number,
    ): Promise<TsDefinitionInfo[] | undefined>;
    getReferencesAtPosition(
      fileName: string,
      position: number,
    ): Promise<TsReferenceEntry[] | undefined>;
    getSemanticDiagnostics(fileName: string): Promise<TsDiagnostic[]>;
    updateExtraLibs(extraLibs: Record<string, TsExtraLib>): Promise<void>;
  }
}

/** Monaco's default keybinding registry and editor-action list, read (never written) to warn when
 *  a Code navigation chord shadows one of Monaco's own (nav-keybindings spec §3). */
declare module 'monaco-editor/esm/vs/platform/keybinding/common/keybindingsRegistry.js' {
  export interface KeybindingChordLike {
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    keyCode: number;
  }
  export interface KeybindingItemLike {
    command: string | null;
    keybinding: { chords: KeybindingChordLike[] } | null;
    when: { serialize(): string } | null | undefined;
  }
  export const KeybindingsRegistry: { getDefaultKeybindings(): KeybindingItemLike[] };
}

declare module 'monaco-editor/esm/vs/editor/browser/editorExtensions.js' {
  export const EditorExtensionsRegistry: { getEditorActions(): { id: string; label: string }[] };
}

/** Command titles registered through Action2 / MenuRegistry.addCommand, for conflict labels. */
declare module 'monaco-editor/esm/vs/platform/actions/common/actions.js' {
  export const MenuRegistry: {
    getCommand(id: string): { title: string | { value: string } } | undefined;
  };
}

/** The editor with every contribution and no languages, which vitest loads far faster than the barrel. */
declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor';
}
