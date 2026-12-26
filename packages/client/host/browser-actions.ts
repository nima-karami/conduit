import type { HostCalls } from '@conduit/workspace/contracts/client-host';
import {
  TERMINAL_IMAGE_BYTES,
  TERMINAL_IMAGE_COUNT,
} from '@conduit/workspace/contracts/terminal-images';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import type {
  TerminalPastePayload,
  TerminalPasteResult,
} from '@conduit/workspace/workbench/contracts/terminal-paste';

type Emit = (event: HostToWebview) => void;
export function refuseAction(message: WebviewToHost, reason: string, emit: Emit) {
  switch (message.type) {
    case 'session:relaunchBatch':
      emit({ type: 'session:relaunchBatchResult', requestId: message.requestId, relaunched: [] });
      break;
    case 'session:addRoot':
    case 'session:removeRoot':
    case 'session:setHome':
    case 'session:setProject':
    case 'session:reparent':
    case 'session:cancelMove':
      if (message.requestId !== undefined)
        emit({
          type: 'session:opResult',
          requestId: message.requestId,
          ok: false,
          message: reason,
        });
      break;
    case 'session:locateFolder':
      emit({
        type: 'session:locateResult',
        requestId: message.requestId,
        ok: false,
        reason: 'server-unavailable',
      });
      break;
    case 'project:deletePreview':
      emit({
        type: 'project:deletePreviewResult',
        requestId: message.requestId,
        rules: [],
        unavailable: true,
      });
      break;
    case 'folder:probe':
      emit({
        type: 'folder:probeResult',
        requestId: message.requestId,
        results: [],
        error: 'server-unavailable',
      });
      break;
    case 'launch:preview':
      emit({
        type: 'launch:previewResult',
        requestId: message.requestId,
        skippedAddDirRoots: [],
        error: 'unresolvable',
      });
      return;
    case 'brief:agentPreview':
      emit({
        type: 'brief:agentPreviewed',
        requestId: message.requestId,
        supported: false,
        has: false,
      });
      return;
    case 'brief:probe':
      emit({ type: 'brief:probed', requestId: message.requestId, ok: false, error: 'brief-io' });
      break;
    case 'openRepo':
      if (message.requestId !== undefined) {
        emit({
          type: 'openRepo:result',
          requestId: message.requestId,
          droppedRoots: [],
          error: 'server-unavailable',
        });
        return;
      }
      break;
    case 'updateServerSettings':
      emit({
        type: 'serverSettings:result',
        requestId: message.requestId,
        ok: false,
        settings: DEFAULT_SETTINGS,
      });
      break;
    case 'mcp:policyRetry':
    case 'mcp:acknowledgeMigration':
    case 'mcp:deleteProfile':
    case 'mcp:saveProfile':
    case 'mcp:saveAssignment':
      emit({
        type: 'mcp:policyEditResult',
        requestId: message.requestId,
        result: { ok: false, error: 'read-only' },
      });
      return;
    case 'mcp:compose':
      emit({
        type: 'mcp:sent',
        requestId: message.requestId,
        result: {
          ok: false,
          error: { code: 'host_unavailable', message: reason, retryable: true },
        },
      });
      return;
    case 'folder:pick':
      emit({ type: 'folder:picked', requestId: message.requestId, path: null });
      break;
    case 'file:pick':
      emit({ type: 'file:picked', requestId: message.requestId, path: null });
      break;
    case 'fs:copyToOsClipboard':
      emit({
        type: 'fs:osClipboardResult',
        requestId: message.requestId,
        ok: false,
        reason: 'unsupported',
      });
      break;
    case 'mcp:attachments:pick':
      emit({
        type: 'mcp:attachmentsPicked',
        requestId: message.requestId,
        result: { ok: false, message: reason },
      });
      return;
    case 'mcp:attachment:save':
      emit({ type: 'mcp:attachmentSaved', requestId: message.requestId, outcome: 'failed' });
      return;
    case 'launcher:addCustom':
      emit({ type: 'launcher:added', requestId: message.requestId, error: reason });
      return;
  }
  emit({ type: 'error', message: reason });
}

export function browserAction(message: WebviewToHost, emit: Emit) {
  switch (message.type) {
    case 'win:new':
      window.open(location.origin, '_blank', 'noopener,noreferrer');
      return true;
    case 'fs:copyImage': {
      const write = async () => {
        try {
          const image = new Blob([new Uint8Array(message.png)], { type: 'image/png' });
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
          emit({ type: 'fs:copyImageResult', requestId: message.requestId, outcome: 'copied' });
        } catch {
          emit({ type: 'fs:copyImageResult', requestId: message.requestId, outcome: 'failed' });
        }
      };
      void write();
      return true;
    }
    case 'folder:pick':
    case 'file:pick':
    case 'mcp:attachments:pick':
    case 'mcp:attachment:save':
    case 'openWith':
    case 'revealInExplorer':
    case 'openExternalPath':
    case 'fs:copyToOsClipboard':
    case 'fs:startNativeDrag':
    case 'fs:armDragDownload':
    case 'server:retry':
    case 'server:restartService':
    case 'server:stopAllAndContinue':
    case 'server:restartAgentsToUpdate':
    case 'app:quitAndStopAgents':
    case 'revealLogs':
    case 'session:move':
    case 'session:dragEnd':
      refuseAction(message, 'Open Conduit on the computer to use this action.', emit);
      return true;
    case 'openRepo':
    case 'launcher:addCustom':
    case 'launcher:removeCustom':
    case 'session:relaunchBatch':
    case 'session:reparent':
    case 'session:cancelMove':
    case 'project:deletePreview':
    case 'folder:probe':
    case 'launch:preview':
    case 'brief:agentPreview':
    case 'brief:probe':
    case 'session:addRoot':
    case 'session:removeRoot':
    case 'session:locateFolder':
    case 'session:setHome':
    case 'session:setProject':
    case 'project:create':
    case 'project:delete':
    case 'project:rename':
    case 'project:reorder':
    case 'mcp:compose':
    case 'mcp:saveProfile':
    case 'mcp:deleteProfile':
    case 'mcp:saveAssignment':
    case 'mcp:retry':
    case 'mcp:policyRetry':
    case 'mcp:acknowledgeMigration':
    case 'mcp:setAway':
    case 'updateServerSettings':
      refuseAction(message, 'Choose a machine before making this change.', emit);
      return true;
    default:
      return false;
  }
}

function base64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
export async function remotePaste(
  calls: HostCalls,
  session: string,
  source: TerminalPastePayload,
): Promise<TerminalPasteResult> {
  try {
    if (source.kind === 'clipboard') {
      const text = await navigator.clipboard.readText();
      if (text) return { kind: 'text', text };
      if (!navigator.clipboard.read) return { kind: 'none' };
      const items = await navigator.clipboard.read();
      const files = [];
      for (const item of items) {
        if (item.types.includes('image/png')) {
          const blob = await item.getType('image/png');
          files.push({ name: `image-${files.length + 1}.png`, data: await blob.arrayBuffer() });
        }
      }
      source = { kind: 'drop', files };
    }
    if (!source.files.length) return { kind: 'none' };
    if (
      source.files.length > TERMINAL_IMAGE_COUNT ||
      source.files.reduce((n, f) => n + f.data.byteLength, 0) > TERMINAL_IMAGE_BYTES
    )
      return {
        kind: 'error',
        message:
          'Drop up to 8 files totaling 8 MiB here. For larger files or folders, use File Explorer.',
      };
    const paths = await calls.pasteFiles(
      session,
      source.files.map((f) => ({ name: f.name, base64: base64(f.data) })),
    );
    if (
      !Array.isArray(paths) ||
      paths.length !== source.files.length ||
      paths.some((p) => typeof p !== 'string' || !p)
    )
      throw Error();
    return { kind: 'paths', paths, windows: /^(?:[A-Za-z]:|\\\\)/.test(paths[0]) };
  } catch {
    return { kind: 'error', message: 'Could not paste into the remote terminal.' };
  }
}
