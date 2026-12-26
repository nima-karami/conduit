import { withTimeout } from '@conduit/workspace/with-timeout';
import type * as monaco from 'monaco-editor';
import { typescript as monacoTs } from 'monaco-editor';

const REPLACED = Symbol('replaced');

/**
 * Asks Monaco's TS (or JS) worker, and asks the new one when the worker is replaced meanwhile.
 *
 * Monaco disposes the worker whenever the compiler options change, as they do when a project's
 * tsconfig arrives, and what was waiting for it, even just to be handed the worker, never settles.
 */
export async function askTsWorker<Worker, Answer>(
  language: string,
  uri: monaco.Uri | undefined,
  ask: (worker: Worker) => Promise<Answer>,
): Promise<Answer>;
/** Each worker gets `ms` to be there and answer, then the result is `late`. */
export async function askTsWorker<Worker, Answer, Late>(
  language: string,
  uri: monaco.Uri | undefined,
  ask: (worker: Worker) => Promise<Answer>,
  limit: { ms: number; late: Late },
): Promise<Answer | Late>;
export async function askTsWorker<Worker, Answer, Late>(
  language: string,
  uri: monaco.Uri | undefined,
  ask: (worker: Worker) => Promise<Answer>,
  limit?: { ms: number; late: Late },
): Promise<Answer | Late> {
  const js = language === 'javascript';
  const defaults = js ? monacoTs.javascriptDefaults : monacoTs.typescriptDefaults;
  const once = async () => {
    const getWorker = await (js ? monacoTs.getJavaScriptWorker() : monacoTs.getTypeScriptWorker());
    // The proxy carries our subclass's methods at runtime; Monaco's type describes only its own.
    return ask((await (uri ? getWorker(uri) : getWorker())) as unknown as Worker);
  };
  for (;;) {
    let replace = () => {};
    const replaced = new Promise<typeof REPLACED>((resolve) => {
      replace = () => resolve(REPLACED);
    });
    const watch = defaults.onDidChange(() => replace());
    try {
      const race = Promise.race<unknown>([once(), replaced]);
      const answer = await (limit ? withTimeout(race, limit.ms, limit.late) : race);
      if (answer !== REPLACED) return answer as Answer | Late;
    } finally {
      watch.dispose();
    }
  }
}
