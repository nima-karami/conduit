// Per-CLI launch wiring for the conduit MCP server (spec §3.1). Cursor is the opt-in exception:
// it reads the user config and receives only its token and endpoint in the PTY env.
import type { McpAdapter } from '@conduit/workspace/conduit-mcp/adapters';
import { CODEX_TOOL_TIMEOUT_SEC } from '@conduit/workspace/conduit-mcp/install-entries';
import type { McpUnavailableReason } from '@conduit/workspace/conduit-mcp/types';
import { batchGuarded, firstCmdMetachar } from '@conduit/workspace/launch-args';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';

export interface McpServerCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export type McpLaunchWiring =
  | { ok: true; args: string[]; configJson: string | null; settingsJson: string | null }
  | { ok: false; reason: Extract<McpUnavailableReason, 'cmd-metachar' | 'unquotable-path'> };

/**
 * ELECTRON_RUN_AS_NODE lives only in the server's own env entry, never the PTY env: otherwise any
 * Electron app started from that shell would run as Node (spec §3.1).
 */
export function mcpServerCommand(
  execPath: string,
  shimPath: string,
  endpoint: string,
): McpServerCommand {
  return {
    command: execPath,
    args: [shimPath, '--endpoint', endpoint],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

// Every tool of server conduit: Conduit's own policy is the only gate (spec 2026-10-31-conduit-mcp-single-gate).
const CLAUDE_ALLOWED_TOOLS = 'mcp__conduit';

/** A TOML literal string has no escapes, so a quote or newline can't be represented at all. */
const tomlLiteral = (v: string): string | undefined => (/['\r\n]/.test(v) ? undefined : `'${v}'`);

function codexArgs(server: McpServerCommand): string[] | undefined {
  const command = tomlLiteral(server.command);
  const args = server.args.map(tomlLiteral);
  const env = Object.entries(server.env).map(([k, v]) => {
    const lit = tomlLiteral(v);
    return lit === undefined ? undefined : `${k}=${lit}`;
  });
  if (command === undefined || args.includes(undefined) || env.includes(undefined))
    return undefined;
  return [
    `mcp_servers.conduit.command=${command}`,
    `mcp_servers.conduit.args=[${args.join(',')}]`,
    `mcp_servers.conduit.env={${env.join(',')}}`,
    // Codex strips the PTY env from MCP children unless named here (spec §2, measured S0).
    "mcp_servers.conduit.env_vars=['CONDUIT_SESSION_TOKEN']",
    // 'approve', not 'auto': auto still prompts per call. Conduit's tool policy is the only gate (see docs/specs/archive/2026-10-31-conduit-mcp-single-gate.md).
    "mcp_servers.conduit.default_tools_approval_mode='approve'",
    `mcp_servers.conduit.tool_timeout_sec=${CODEX_TOOL_TIMEOUT_SEC}`,
  ].flatMap((pair) => ['-c', pair]);
}

export function mcpLaunchWiring(i: {
  adapter: McpAdapter;
  platform: HostPlatform;
  resolvedCommand: string | undefined;
  server: McpServerCommand;
  configFile: string;
  claudeSettings?: { file: string; json: string } | null;
}): McpLaunchWiring {
  let args: string[];
  let configJson: string | null = null;
  let settingsJson: string | null = null;
  switch (i.adapter.wiring) {
    case 'mcp-config-flag':
      // Last: both flags are variadic, so a positional after them would be read as a value.
      args = [
        ...(i.claudeSettings ? ['--settings', i.claudeSettings.file] : []),
        '--mcp-config',
        i.configFile,
        '--allowedTools',
        CLAUDE_ALLOWED_TOOLS,
      ];
      settingsJson = i.claudeSettings?.json ?? null;
      configJson = JSON.stringify({
        mcpServers: {
          conduit: {
            type: 'stdio',
            command: i.server.command,
            args: i.server.args,
            env: i.server.env,
          },
        },
      });
      break;
    case 'codex-c-flags': {
      const c = codexArgs(i.server);
      if (!c) return { ok: false, reason: 'unquotable-path' };
      args = c;
      break;
    }
    case 'cursor-global':
      // Cursor's user MCP entry carries placeholders; no per-launch CLI args exist (spec §3.3).
      return { ok: true, args: [], configJson: null, settingsJson: null };
  }
  // A launch that would trip the metachar guard goes without messaging, never broken (spec §3.1).
  if (
    batchGuarded(i.platform, i.resolvedCommand) &&
    args.some((a) => firstCmdMetachar(a) !== undefined)
  ) {
    return { ok: false, reason: 'cmd-metachar' };
  }
  return { ok: true, args, configJson, settingsJson };
}
