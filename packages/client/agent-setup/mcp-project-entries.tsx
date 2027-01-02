import type { CliInstallStatus } from '@conduit/workspace/conduit-mcp/install-types';
import type {
  ProjectSetupRequest,
  ProjectSetupResult,
} from '@conduit/workspace/conduit-mcp/setup-types';
import { useRef, useState } from 'react';
import { SessionGlyph } from '../icons';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { ItemRow } from '../settings/rows';

type OnAct = (req: ProjectSetupRequest) => Promise<ProjectSetupResult | null>;

export function McpProjectEntries({
  status,
  projectPath,
  onAct,
}: {
  status: { clis: Pick<CliInstallStatus, 'cli' | 'project'>[] } | null;
  projectPath: string;
  onAct: OnAct;
}) {
  const S = MCP_STR.install;
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const rows = status?.clis.flatMap(({ cli, project }) =>
    (project?.entries ?? []).map((entry) => ({ cli, entry })),
  );
  if (!rows?.length && !error) return null;
  return (
    <div ref={list}>
      {rows?.map(({ cli, entry }) => {
        const key = `${cli}:${entry.scope}`;
        return (
          <ItemRow
            key={key}
            icon={<SessionGlyph icon={cli} size={16} />}
            name={projectPath}
            detail={entry.state === 'error' ? S.projectState[entry.state] : undefined}
            control={
              (entry.state === 'ours' || entry.state === 'other-conduit') && (
                <button
                  type="button"
                  className="btn btn--sm"
                  aria-label={`${S.removeAria(cli, entry.scope)} from ${projectPath}`}
                  aria-busy={pending === key || undefined}
                  aria-disabled={pending !== null || undefined}
                  onClick={async (event) => {
                    if (pending) return;
                    const trigger = event.currentTarget;
                    setPending(key);
                    setError('');
                    try {
                      const reply = await onAct({
                        cli,
                        action: 'remove',
                        path: projectPath,
                        entryScope: entry.scope,
                      });
                      if (reply && !reply.ok) setError(S.actionFailed(entry.path, reply.code));
                      if (reply?.ok)
                        requestAnimationFrame(() => {
                          if (trigger.isConnected || document.activeElement !== document.body)
                            return;
                          (
                            list.current?.querySelector('button') ??
                            document.querySelector<HTMLButtonElement>('.agents-edit-file button')
                          )?.focus();
                        });
                    } finally {
                      setPending(null);
                    }
                  }}
                >
                  {S.remove}
                </button>
              )
            }
          />
        );
      })}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
