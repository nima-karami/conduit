import * as z from 'zod';
import type { McpRendererMessage } from '../conduit-mcp/host';
import { type ClientPart, parsed, typeOf } from './part';

export type UiResult = Extract<McpRendererMessage, { type: 'mcp:uiResult' }>;
/** This client as a window that an agent's work can be shown in. */
export interface ClientWindow {
  focus(focused: boolean): void;
  answer(result: UiResult): Promise<void>;
  remove(): void;
}

const focusMessage = z.strictObject({ type: z.literal('window:focus'), focused: z.boolean() });
const resultMessage = z.strictObject({
  type: z.literal('mcp:uiResult'),
  requestId: z.string().min(1).max(200),
  // Parsed against what was asked, where the question waits.
  result: z.unknown(),
});

/** The agents this client says it has on screen. Read, never handled: the part that takes it follows. */
const visibleMessage = z.looseObject({ type: z.literal('visible'), ids: z.array(z.string()) });

/** Who is looking at what stays between this client and the engine: nothing is sent on. */
export function createWindowPart(
  window: ClientWindow | undefined,
  visible: (ids: ReadonlySet<string>) => void,
): ClientPart {
  return {
    post(raw) {
      const type = typeOf(raw);
      if (type === 'visible') {
        const seen = visibleMessage.safeParse(raw);
        if (seen.success) visible(new Set(seen.data.ids));
        return null;
      }
      if (type === 'window:focus') {
        return (async () => window?.focus(parsed(focusMessage, raw).focused))();
      }
      if (type === 'mcp:uiResult') {
        return (async () => {
          const { requestId, result } = parsed(resultMessage, raw);
          await window?.answer({ type: 'mcp:uiResult', requestId, result });
        })();
      }
      return null;
    },
    call: () => null,
    close() {
      window?.remove();
    },
  };
}
