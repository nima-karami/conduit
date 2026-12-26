import * as monaco from 'monaco-editor';
import { type RefObject, useEffect, useRef } from 'react';
import { codeFontFamily } from './monaco-theme';

/**
 * Re-applies the code font to an editor when the person picks another one. `always` is what the
 * editor loses on any update that leaves it out: a diff editor's accessible names.
 */
export function useCodeFont<Options extends object = object>(
  editorRef: RefObject<{ updateOptions(options: Options & { fontFamily: string }): void } | null>,
  fontMono: string | undefined,
  fontSize: number,
  always?: RefObject<Options>,
): void {
  const size = useRef(fontSize);
  size.current = fontSize;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the family is read off <html>'s CSS var, which fontMono changes; rAF because that is set in the same commit.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const fontFamily = codeFontFamily();
      editorRef.current?.updateOptions({ ...(always?.current as Options), fontFamily });
      // Monaco keeps the glyph widths it first measured, which are the fallback's until the
      // bundled face has loaded.
      void document.fonts
        ?.load(`${size.current}px ${fontFamily}`)
        .then(() => monaco.editor.remeasureFonts());
    });
    return () => cancelAnimationFrame(id);
  }, [fontMono]);
}
