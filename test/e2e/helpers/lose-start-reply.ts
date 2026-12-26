import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { withStarts as realStarts } from '../../../apps/engine/network/session/remote-starts';

// Only the disposable second Engine imports this decorator. Let the real launch finish,
// then drop the first dialog request’s answers, including transport resends with the same id.
export const withStarts: typeof realStarts = (workbench, deps) => {
  const starts = realStarts(workbench, deps);
  let firstRequest: number | undefined;
  return {
    ...starts,
    open(channel, who, files) {
      return starts.open(
        {
          kind: channel.kind,
          name: channel.name,
          close: (reason) => channel.close(reason),
          async send(text) {
            const { message } = JSON.parse(text);
            if (message?.type === 'openRepo:result' && message.sessionId) {
              const { requestId, sessionId } = message;
              appendFileSync(
                join(__dirname, 'answers.jsonl'),
                `${JSON.stringify({ requestId, sessionId })}\n`,
              );
              firstRequest ??= requestId;
              if (requestId === firstRequest) return;
            }
            return channel.send(text);
          },
        },
        who,
        files,
      );
    },
  };
};
