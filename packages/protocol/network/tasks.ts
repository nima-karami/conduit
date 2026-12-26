import * as z from 'zod';
import { type SessionAddress, sessionAddress } from './directory';
import { fileChange } from './library';
import { attachmentManifest, attachmentPart } from './message-attachments';
import type { NetworkErrorCode } from './result';
import { id, name, time } from './result';

export const TASK_CHAIN_MAX = 8;
export const task = z.strictObject({
  id,
  chain: z
    .array(sessionAddress)
    .min(1)
    .max(TASK_CHAIN_MAX)
    .refine(
      (chain) => new Set(chain.map((s) => `${s.machine}/${s.session}`)).size === chain.length,
      'a session appears once in a chain',
    ),
  state: z.enum(['active', 'done', 'cancelled']),
});
export type Task = z.infer<typeof task>;

/** As sent, in JSON: a character can take up to six bytes there. A whole call has to fit in 2 MiB. */
const TEXT_BYTES = 1.5 * 1024 * 1024;
const text = z
  .string()
  .max(1024 * 1024)
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= TEXT_BYTES,
    'The text is too long',
  );
const parentTask = z.union([id, z.literal('none')]).optional();
export const openSessionArgs = z.strictObject({
  path: z.string().min(1).max(32_768),
  agent: z.string().min(1).max(64),
  model: z.string().max(64).optional(),
  label: name.optional(),
  message: text.optional(),
  space: id.optional(),
});
export type OpenSessionArgs = z.infer<typeof openSessionArgs>;

/** Tools an agent may run on another machine as they are, beside the ones with their own shape below. */
export const routedTool = z.enum([
  'list_agents',
  'open_terminal',
  'send_input',
  'read_screen',
  'close_session',
  'attach_folder',
]);
export type RoutedTool = z.infer<typeof routedTool>;

export const agentCall = z.strictObject({
  /** The same id again returns the first outcome. */
  id,
  task: task.nullable(),
  from: sessionAddress,
  body: z.discriminatedUnion('tool', [
    z.strictObject({
      tool: z.literal('open_session'),
      args: openSessionArgs,
      confirmed: z.array(id).max(1000).optional(),
    }),
    z.strictObject({
      tool: z.literal('send_message'),
      to: sessionAddress,
      text,
      attachments: z.strictObject({ expiresAt: time, files: attachmentManifest }).optional(),
    }),
    z.strictObject({
      tool: z.literal('send_message_part'),
      to: sessionAddress,
      part: attachmentPart,
    }),
    z.strictObject({
      tool: z.literal('discard_message_parts'),
      to: sessionAddress,
      message: id,
      expiresAt: time,
    }),
    z.strictObject({ tool: z.literal('submit_worker_report'), to: sessionAddress, text }),
    z.strictObject({ tool: z.literal('cancel_task') }),
    z.strictObject({
      tool: z.literal('run'),
      name: routedTool,
      args: z.record(z.string(), z.unknown()),
    }),
  ]),
});
export type AgentCall = z.infer<typeof agentCall>;
export type CallOutcome =
  | { ok: true; value: unknown }
  | { ok: false; error: NetworkErrorCode; message: string };

const libraryPath = z.string().min(1).max(1024);
/** What the agent itself passes. The engine fills the chain; an unknown field is refused. */
export const agentToolArgs = {
  open_session: openSessionArgs.extend({
    machine: z.string().max(128).optional(),
    parentTask,
    requestId: id.optional(),
  }),
  send_message: z.strictObject({ parentTask, requestId: id.optional() }),
  submit_worker_report: z.strictObject({ task: id, text, requestId: id }),
  cancel_task: z.strictObject({ task: id }),
  browse_library: z.strictObject({
    network: name.optional(),
    collection: name.optional(),
    path: libraryPath.optional(),
    cursor: z.string().max(256).optional(),
  }),
  search_library: z.strictObject({
    network: name.optional(),
    query: z.string().trim().min(1).max(256),
    collection: name.optional(),
    kind: z.enum(['skill', 'instructions', 'doc', 'folder']).optional(),
  }),
  read_library: z.strictObject({
    network: name.optional(),
    path: libraryPath,
    offset: z.int().nonnegative().optional(),
    limit: z.int().min(1).max(2000).optional(),
  }),
  /** `version` is what the read tools returned: the version the change was made against. */
  submit_library_proposal: z.strictObject({
    network: name.optional(),
    version: time,
    files: z.array(fileChange).min(1).max(4096),
    reason: z.string().trim().min(1).max(2000),
    requestId: id,
  }),
  /** Only for when a person asks about friction. */
  read_friction: z.strictObject({
    network: name.optional(),
    before: id.optional(),
    handled: z.boolean().optional(),
  }),
  record_friction: z.strictObject({
    what: z.string().trim().min(1).max(4000),
    project: name.optional(),
    causes: z.string().max(4000).optional(),
    requestId: id,
  }),
} as const;

export const MAIL_LIFETIME_MS = 30 * 24 * 3_600_000;
export const MAILBOX_BYTES = 64 * 1024 * 1024;
/** Letters and unseen outcomes together. One machine that never collects may not fill it for the others. */
export const MAILBOX_LETTERS = { all: 1000, sender: 250 };
export const sealedMail = z.strictObject({
  id,
  to: id,
  keySerial: id,
  expiresAt: time,
  sealed: z.string().max(3 * 1024 * 1024),
});
export type SealedMail = z.infer<typeof sealedMail>;
export type { SessionAddress };
