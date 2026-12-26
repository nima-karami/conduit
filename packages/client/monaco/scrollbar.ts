import type * as monaco from 'monaco-editor';

/**
 * The page's scrollbar (styles.css `::-webkit-scrollbar`: a 5px thumb in a 9px lane) for Monaco,
 * which draws its own. Sizes are options because Monaco writes them inline.
 */
export const SLIM_SCROLLBAR: monaco.editor.IEditorScrollbarOptions = {
  verticalSliderSize: 5,
  horizontalSliderSize: 5,
  horizontalScrollbarSize: 9,
};
