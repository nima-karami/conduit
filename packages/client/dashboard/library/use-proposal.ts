import type { FileChange } from '@conduit/protocol/network/library';
import { useState } from 'react';
import { contentOf } from './approval';
import type { Open } from './changes';
import { useLibrary } from './common';

/** Sends a draft. One that was changed after a lost answer stays open: what was sent first may be proposed already. */
export function useProposal(open: Open, close: () => void) {
  const { api, refresh } = useLibrary();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState<string>();
  async function propose(base: number, files: FileChange[], reason: string) {
    const made = await api.submit(base, files, reason, id);
    if (contentOf(made) === contentOf({ base, files }) && made.reason === reason) {
      close();
      open(made);
      return;
    }
    setId(crypto.randomUUID());
    setNote('The earlier text is already proposed.');
    refresh();
  }
  return { propose, note };
}
