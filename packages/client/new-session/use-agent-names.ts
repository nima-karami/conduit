import { useEffect, useRef, useState } from 'react';
import { callsOn } from '../bridge';
import { cliName } from './new-session-strings';

/**
 * What a machine calls its programs. The directory has only their ids, because names of a person's own
 * commands never reach the Cloud; the machine tells its owner.
 */
export function useAgentNames(ownMachine: string | null) {
  const [read, setRead] = useState<{ machine: string; names: Map<string, string> } | null>(null);
  const version = useRef(0);
  useEffect(() => {
    if (ownMachine === null) return;
    const request = ++version.current;
    void callsOn(ownMachine)
      .config({ op: 'launchers.get' })
      .then((reply) => {
        if (request !== version.current || !reply.ok || reply.result.op !== 'launchers') return;
        const { agents } = reply.result;
        setRead({ machine: ownMachine, names: new Map(agents.map((one) => [one.id, one.label])) });
      });
    return () => {
      ++version.current;
    };
  }, [ownMachine]);
  return {
    nameOf: (id: string) => (read?.machine === ownMachine && read.names.get(id)) || cliName(id),
    async add(commandLine: string, label: string) {
      if (!ownMachine)
        return { ok: false as const, error: 'Only the machine owner can add a command' };
      const request = ++version.current;
      const reply = await callsOn(ownMachine).config({
        op: 'launchers.add',
        commandLine,
        label: label.trim() || null,
      });
      if (!reply.ok) return { ok: false as const, error: reply.message };
      if (reply.result.op !== 'launchers')
        return { ok: false as const, error: 'The machine returned an unexpected result.' };
      // The Engine appends custom launchers in registry order and returns the list in the same call.
      const id = reply.result.launchers.filter((launcher) => launcher.kind === 'custom').at(-1)?.id;
      const added = reply.result.agents.find((agent) => agent.id === id);
      if (!added)
        return { ok: false as const, error: 'The machine did not return the added command.' };
      if (version.current === request)
        setRead({
          machine: ownMachine,
          names: new Map(reply.result.agents.map((a) => [a.id, a.label])),
        });
      return { ok: true as const, id: added.id };
    },
  };
}
