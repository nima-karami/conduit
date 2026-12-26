import { BASE_COMPILER_OPTIONS } from '@conduit/workspace/tsconfig-map';
import * as monaco from 'monaco-editor';
import { typescript as monacoTypescript } from 'monaco-editor';
import { motionLevel, onMotionLevelChange } from '../motion/allowed';
import { workerUrl } from '../worker-url';

// Must run before any monaco-editor import is used.
type MonacoEnv = { getWorker: (workerId: string, label: string) => Worker };
(self as unknown as { MonacoEnvironment: MonacoEnv }).MonacoEnvironment = {
  getWorker: (_workerId: string, label: string) => {
    switch (label) {
      case 'typescript':
      case 'javascript':
        return new Worker(workerUrl('ts.worker.js'));
      case 'html':
      case 'handlebars':
      case 'razor':
        return new Worker(workerUrl('monaco-html.worker.js'));
      case 'css':
      case 'scss':
      case 'less':
        return new Worker(workerUrl('monaco-css.worker.js'));
      case 'json':
        return new Worker(workerUrl('monaco-json.worker.js'));
      default:
        return new Worker(workerUrl('monaco-editor.worker.js'));
    }
  },
};

// Keep red error squiggles off, but the language service stays active so
// go-to-definition / hover / peek still work across files once models load.
monacoTypescript.typescriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: true,
});
monacoTypescript.javascriptDefaults.setDiagnosticsOptions({
  noSemanticValidation: true,
  noSyntaxValidation: true,
});

// Baseline options until a project's own tsconfig arrives with the index (ts-project.ts).
// Shared with that path so there is one set of defaults, not two that can drift.
monacoTypescript.typescriptDefaults.setCompilerOptions(BASE_COMPILER_OPTIONS);
monacoTypescript.javascriptDefaults.setCompilerOptions(BASE_COMPILER_OPTIONS);
monacoTypescript.typescriptDefaults.setEagerModelSync(true);
monacoTypescript.javascriptDefaults.setEagerModelSync(true);

// Monaco measures its font once and caches it for the window, and never watches web fonts. The
// editor font arrives from a stylesheet after the first editor has measured the fallback, which
// leaves every caret, selection and hit-test drifting from the painted text.
document.fonts.addEventListener('loadingdone', () => monaco.editor.remeasureFonts());

// Expose monaco for debugging / verification (e.g. querying the TS language worker).
(window as unknown as { monaco: typeof monaco }).monaco = monaco;

// Monaco's cursor blinks from a script, which no style reaches.
const cursor = () => ({
  cursorBlinking: motionLevel() === 'off' ? ('solid' as const) : ('blink' as const),
});
monaco.editor.onDidCreateEditor((editor) => editor.updateOptions(cursor()));
onMotionLevelChange(() => {
  for (const editor of monaco.editor.getEditors()) editor.updateOptions(cursor());
});
