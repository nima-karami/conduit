import type { AttachmentRecord, ToolErrorCode } from '@conduit/workspace/conduit-mcp/types';
import type { McpAttachmentPayload } from '@conduit/workspace/conduit-mcp/ui-types';
import { useEffect, useId, useRef, useState } from 'react';
import { canSave } from '../bridge';
import { requestHost } from '../host-request';
import { IconWorking, Loading } from '../loading/loading';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { ModalLayer } from './modal-layer';

export interface AttachmentViewModalProps {
  api: ConduitMcpApi;
  messageId: string;
  attachment: AttachmentRecord;
  onClose(): void;
}

type Load = { t: 'loading' } | { t: 'ready'; payload: McpAttachmentPayload } | { t: 'missing' };

/** Text the store snapshotted is UTF-8 (spec §3.3); a decode error shows replacement chars. */
function decodeText(base64: string): string {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const isText = (mime: string) => mime.startsWith('text/') || mime === 'application/json';
const isImage = (mime: string) => mime.startsWith('image/');

/** Open attachment (spec §8 Thread): text in a pre, an image as an img, anything else as facts. */
export function AttachmentViewModal({
  api,
  messageId,
  attachment,
  onClose,
}: AttachmentViewModalProps) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>({ t: 'loading' });
  const dialogRef = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(dialogRef);
  const titleId = useId();

  useEffect(() => {
    let live = true;
    void api
      .getAttachment(messageId, attachment.attachmentId)
      .then((r: McpAttachmentPayload | ToolErrorCode | null) => {
        if (!live) return;
        setLoad(r && typeof r === 'object' ? { t: 'ready', payload: r } : { t: 'missing' });
      });
    return () => {
      live = false;
    };
  }, [api, messageId, attachment.attachmentId]);

  const close = () => {
    restoreFocus();
    onClose();
  };

  const facts = (
    <p className="mcpmsg-attview__facts">
      {attachment.mime} · {MCP_STR.attachmentBytes(attachment.bytes)}
    </p>
  );

  let content: React.ReactNode;
  if (load.t === 'loading') {
    content = null;
  } else if (load.t === 'missing') {
    content = <p className="mcpmsg-attview__note">{MCP_STR.attachmentMissing}</p>;
  } else if (isText(load.payload.mime)) {
    content = <pre className="mcpmsg-attview__text">{decodeText(load.payload.base64)}</pre>;
  } else if (isImage(load.payload.mime)) {
    content = (
      <img
        className="mcpmsg-attview__img"
        alt={attachment.name}
        src={`data:${load.payload.mime};base64,${load.payload.base64}`}
      />
    );
  } else {
    content = <p className="mcpmsg-attview__note">{MCP_STR.attachmentUnsupported}</p>;
  }

  return (
    <ModalLayer pops onDismiss={close}>
      <div
        ref={dialogRef}
        className="modal mcpmsg-attview"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal__head">
          <span id={titleId} className="modal__title">
            {attachment.name}
          </span>
          {facts}
        </div>
        <div className="mcpmsg-attview__body">
          <Loading
            ready={load.t !== 'loading'}
            kind={isImage(attachment.mime) ? 'picture' : 'text'}
            label={MCP_STR.attachmentLoading}
            room={200}
          >
            {content}
          </Loading>
        </div>
        <div className="modal__foot">
          <div>
            {canSave && load.t === 'ready' && (
              <button
                type="button"
                className="btn btn--sm"
                disabled={saving}
                aria-busy={saving || undefined}
                onClick={async () => {
                  setSaving(true);
                  setSaveError(null);
                  const reply = await requestHost(
                    (requestId) => ({
                      type: 'mcp:attachment:save',
                      requestId,
                      messageId,
                      attachmentId: attachment.attachmentId,
                    }),
                    ['mcp:attachmentSaved'],
                    300_000,
                  );
                  if (reply?.outcome === 'mark-failed')
                    setSaveError(
                      'Couldn’t mark this file as downloaded from the internet, so it wasn’t saved.',
                    );
                  else if (!reply || reply.outcome === 'failed')
                    setSaveError('Could not save this attachment.');
                  setSaving(false);
                }}
              >
                {saving && <IconWorking size={12} />}
                Save as…
              </button>
            )}
            {saveError && (
              <p className="modal__error" role="alert">
                {saveError}
              </p>
            )}
          </div>
          <button type="button" className="btn btn--sm" autoFocus onClick={close}>
            {MCP_STR.close}
          </button>
        </div>
      </div>
    </ModalLayer>
  );
}
