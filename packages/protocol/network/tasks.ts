import * as z from '@conduit/protocol/zod-mini';
import { type SessionAddress, sessionAddress } from './directory';
import { fileChange } from './library';
import { attachmentManifest, attachmentPart } from './message-attachments';
import type { NetworkErrorCode } from './result';
import { id, name, time } from './result';

export const TASK_CHAIN_MAX = 8;
export const task = z.strictObject({
  id,
  chain: z.array(sessionAddress).check(
    z.minLength(1),
    z.maxLength(TASK_CHAIN_MAX),
    z.refine(
      (chain) => new Set(chain.map((s) => `${s.machine}/${s.session}`)).size === chain.length,
      'a session appears once in a chain',
    ),
  ),
  state: z.enum(['active', 'done', 'cancelled']),
});
export type Task = z.infer<typeof task>;

/** As sent, in JSON: a character can take up to six bytes there. A whole call has to fit in 2 MiB. */
const TEXT_BYTES = 1.5 * 1024 * 1024;
const text = z.string().check(
  z.maxLength(1024 * 1024),
  z.refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= TEXT_BYTES,
    'The text is too long',
  ),
);
const parentTask = z.optional(z.union([id, z.literal('none')]));
export const openSessionArgs = z.strictObject({
  path: z.string().check(z.minLength(1), z.maxLength(32_768)),
  agent: z.string().check(z.minLength(1), z.maxLength(64)),
  model: z.optional(z.string().check(z.maxLength(64))),
  label: z.optional(name),
  message: z.optional(text),
  space: z.optional(id),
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
  task: z.nullable(task),
  from: sessionAddress,
  body: z.discriminatedUnion('tool', [
    z.strictObject({
      tool: z.literal('open_session'),
      args: openSessionArgs,
      confirmed: z.optional(z.array(id).check(z.maxLength(1000))),
    }),
    z.strictObject({
      tool: z.literal('send_message'),
      to: sessionAddress,
      text,
      attachments: z.optional(z.strictObject({ expiresAt: time, files: attachmentManifest })),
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

const libraryPath = z.string().check(z.minLength(1), z.maxLength(1024));
/** What the agent itself passes. The engine fills the chain; an unknown field is refused. */
export const agentToolArgs = {
  open_session: z.extend(openSessionArgs, {
    machine: z.optional(z.string().check(z.maxLength(128))),
    parentTask,
    requestId: z.optional(id),
  }),
  send_message: z.strictObject({ parentTask, requestId: z.optional(id) }),
  submit_worker_report: z.strictObject({ task: id, text, requestId: id }),
  cancel_task: z.strictObject({ task: id }),
  browse_library: z.strictObject({
    network: z.optional(name),
    collection: z.optional(name),
    path: z.optional(libraryPath),
    cursor: z.optional(z.string().check(z.maxLength(256))),
  }),
  search_library: z.strictObject({
    network: z.optional(name),
    query: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    collection: z.optional(name),
    kind: z.optional(z.enum(['skill', 'instructions', 'doc', 'folder'])),
  }),
  read_library: z.strictObject({
    network: z.optional(name),
    path: libraryPath,
    offset: z.optional(z.int().check(z.nonnegative())),
    limit: z.optional(z.int().check(z.gte(1), z.lte(2000))),
  }),
  /** `version` is what the read tools returned: the version the change was made against. */
  submit_library_proposal: z.strictObject({
    network: z.optional(name),
    version: time,
    files: z.array(fileChange).check(z.minLength(1), z.maxLength(4096)),
    reason: z.string().check(z.trim(), z.minLength(1), z.maxLength(2000)),
    requestId: id,
  }),
  /** Only for when a person asks about friction. */
  read_friction: z.strictObject({
    network: z.optional(name),
    before: z.optional(id),
    handled: z.optional(z.boolean()),
  }),
  record_friction: z.strictObject({
    what: z.string().check(z.trim(), z.minLength(1), z.maxLength(4000)),
    project: z.optional(name),
    causes: z.optional(z.string().check(z.maxLength(4000))),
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
  sealed: z.string().check(z.maxLength(3 * 1024 * 1024)),
});
export type SealedMail = z.infer<typeof sealedMail>;
export type { SessionAddress };
