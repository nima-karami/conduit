import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  ATTACHMENT_PART_BYTES,
  type AttachmentManifest,
  attachmentManifest,
} from '@conduit/protocol/network/message-attachments';
import { type AgentCall, agentCall } from '@conduit/protocol/network/tasks';

export type MessageAttachment = { name: string; bytes: Uint8Array };
type Message = Extract<AgentCall['body'], { tool: 'send_message' }>;
type Part = AgentCall & { body: Extract<AgentCall['body'], { tool: 'send_message_part' }> };

export function splitAttachments(
  call: AgentCall & { body: Message },
  files: readonly MessageAttachment[],
  expiresAt: number,
  namedId: (value: string) => string,
): { manifest: AttachmentManifest; parts: Part[] } | null {
  const manifest = files.map(({ name, bytes }, index) => ({
    id: namedId(`${call.id} attachment ${index}`),
    name,
    size: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    parts: Math.max(1, Math.ceil(bytes.byteLength / ATTACHMENT_PART_BYTES)),
  }));
  if (!attachmentManifest.safeParse(manifest).success) return null;
  const parts: Part[] = [];
  const totalBytes = manifest.reduce((sum, file) => sum + file.size, 0);
  for (let file = 0; file < files.length; file++) {
    const { id, parts: count } = manifest[file];
    const bytes = Buffer.from(files[file].bytes);
    for (let index = 0; index < count; index++) {
      parts.push({
        id: namedId(`${call.id} ${id} ${index}`),
        from: call.from,
        task: null,
        body: {
          tool: 'send_message_part',
          to: call.body.to,
          part: {
            message: call.id,
            file: id,
            index,
            expiresAt,
            totalBytes,
            data: bytes
              .subarray(index * ATTACHMENT_PART_BYTES, (index + 1) * ATTACHMENT_PART_BYTES)
              .toString('base64'),
          },
        },
      });
    }
  }
  return { manifest, parts };
}

export function createAttachmentOutbox(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS engine_attachment_outbox(
    id TEXT PRIMARY KEY, message TEXT NOT NULL REFERENCES engine_sent(id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL, call TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS engine_attachment_outbox_by_message ON engine_attachment_outbox(message,sequence);
  CREATE TRIGGER IF NOT EXISTS engine_attachment_outbox_settled AFTER UPDATE OF call ON engine_sent WHEN new.call IS NULL BEGIN
    DELETE FROM engine_attachment_outbox WHERE message=new.id;
  END;`);
  const add = db.prepare('INSERT INTO engine_attachment_outbox VALUES (?,?,?,?)');
  const all = db.prepare(
    'SELECT call FROM engine_attachment_outbox WHERE message=? ORDER BY sequence',
  );
  const one = db.prepare('SELECT message,call FROM engine_attachment_outbox WHERE id=?');
  return {
    put(message: string, parts: readonly AgentCall[]) {
      for (const [sequence, part] of parts.entries())
        add.run(part.id, message, sequence, JSON.stringify(part));
    },
    parts(message: string): AgentCall[] {
      return all.all(message).map(({ call }) => agentCall.parse(JSON.parse(String(call))));
    },
    lookup(id: string) {
      const row = one.get(id);
      return row
        ? { message: String(row.message), call: agentCall.parse(JSON.parse(String(row.call))) }
        : null;
    },
  };
}
