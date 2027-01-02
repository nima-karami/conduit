import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import type {
  ProjectSetupRequest,
  ProjectSetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import type { ConfigResult } from '@conduit/workspace/contracts/machine-config';
import type { AutoResumeMode } from '@conduit/workspace/contracts/scheduler';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentSetupGroup, RemoteAgentSetup } from '../../agent-setup/agent-setup-group';
import { AGENT_SETUP_STR } from '../../agent-setup/agent-setup-strings';
import { McpProjectEntries } from '../../agent-setup/mcp-project-entries';
import type { useAgentSetup } from '../../agent-setup/use-agent-setup';
import { subscribe } from '../../bridge';
import { ConfirmDialog, type ConfirmState } from '../../components/confirm-dialog';
import { Segmented, type SegmentOption } from '../../components/segmented';
import { IconChevron, IconDoc } from '../../icons';
import { MCP_STR } from '../../messages/conduit-mcp-strings';
import { useMarked } from '../../shell/use-marked';
import { ConflictLine } from '../../source-control/conflict-line';
import { ConfigFileEditor } from '../config-file-editor';
import { ItemRow, Section, SetGroup } from '../rows';
import { type SettingsTarget, useSettingsTarget } from '../settings-target';
import { SettingFeedback } from './machine';
import './agents.css';

type LauncherView = Extract<ConfigResult, { op: 'launchers' }>;

export function useLaunchers(
  send: SettingsTarget['config'],
  machineId: string | null,
  wanted: boolean,
) {
  const config = useRef(send);
  config.current = send;
  const [launchers, setLaunchers] = useState<LauncherView>();
  const [error, setError] = useState<string>();
  const request = useRef(0);
  const reload = useCallback(async () => {
    const id = ++request.current;
    const reply = await config.current({ op: 'launchers.get' }, () => request.current === id);
    if (request.current !== id) return;
    if (reply.ok && reply.result.op === 'launchers') {
      setLaunchers(reply.result);
      setError(undefined);
    } else {
      setError(reply.ok ? 'The machine returned an unexpected result.' : reply.message);
    }
  }, []);
  useEffect(() => {
    if (!wanted) return;
    void reload();
    const off = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs.launchers)
        void reload();
    });
    return () => {
      request.current++;
      off();
    };
  }, [wanted, reload, machineId]);
  return { launchers, error, reload };
}

function ProjectEntries({ machineId }: { machineId: string | null }) {
  const { config } = useSettingsTarget();
  const [projects, setProjects] = useState<ProjectSetupStatus[]>([]);
  const [dialog, setDialog] = useState<ConfirmState | null>(null);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const seq = useRef(0);
  const mounted = useRef(false);
  const reviewing = useRef(false);
  const cancelReview = useRef<(() => void) | null>(null);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const reply = await config({ op: 'projectSetup.get' }, () => id === seq.current);
      if (id !== seq.current) return;
      if (reply.ok && reply.result.op === 'projectSetup') {
        setProjects(reply.result.projects);
        setReadError('');
      } else setReadError(reply.ok ? AGENT_SETUP_STR.failed : reply.message);
    } catch {
      if (id === seq.current) setReadError(AGENT_SETUP_STR.failed);
    }
  }, [config]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const off = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs.setup) void refresh();
    });
    return () => {
      mounted.current = false;
      cancelReview.current?.();
      seq.current++;
      off();
    };
  }, [machineId, refresh]);

  const review = async (request: ProjectSetupRequest) => {
    if (reviewing.current) return null;
    reviewing.current = true;
    setError('');
    try {
      const reply = await config({ op: 'projectSetup.plan', request });
      if (!mounted.current) return null;
      if (!reply.ok || reply.result.op !== 'projectSetupPlan') {
        setError(reply.ok ? AGENT_SETUP_STR.failed : reply.message);
        void refresh();
        return null;
      }
      const { id, file } = reply.result.plan;
      const label = MCP_STR.install.remove;
      const yes = await new Promise<boolean>((resolve) => {
        cancelReview.current = () => resolve(false);
        setDialog({
          title: label,
          message: '',
          files: [{ path: file }],
          confirmLabel: label,
          danger: true,
          focusCancel: true,
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        });
      });
      cancelReview.current = null;
      if (!yes || !mounted.current) return null;
      const applied = await config({ op: 'projectSetup.apply', planId: id });
      if (!mounted.current) return null;
      void refresh();
      if (!applied.ok || applied.result.op !== 'projectSetupApplied') {
        setError(applied.ok ? AGENT_SETUP_STR.failed : applied.message);
        return null;
      }
      return applied.result.result;
    } catch {
      if (mounted.current) setError(AGENT_SETUP_STR.failed);
      return null;
    } finally {
      reviewing.current = false;
    }
  };
  return (
    <>
      {projects.some((project) => project.clis.some((cli) => cli.project.entries.length)) && (
        <SetGroup title="Project entries">
          {projects.map((project) => (
            <McpProjectEntries
              key={project.path}
              projectPath={project.path}
              status={project}
              onAct={review}
            />
          ))}
        </SetGroup>
      )}
      {error && <p role="alert">{error}</p>}
      {readError && (
        <div className="settings-machine-state" role="status">
          <span>{readError}</span>
          <button type="button" className="btn btn--sm" onClick={() => void refresh()}>
            {AGENT_SETUP_STR.retry}
          </button>
        </div>
      )}
      {dialog && <ConfirmDialog state={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

const RESUME: SegmentOption<AutoResumeMode>[] = [
  { id: 'on', label: 'Schedule it' },
  { id: 'ask', label: 'Ask me' },
  { id: 'off', label: 'Off' },
];

function ResumeAfterLimit({ connected }: { connected: boolean }) {
  const target = useSettingsTarget();
  const title = 'After a usage limit';
  const value = target.values.autoResume;
  return (
    <SetGroup title="Usage limits">
      <Section title={title}>
        <div className="settings-remote-control">
          <Segmented
            label={title}
            size="small"
            selectOnArrow={false}
            value={value}
            disabled={!connected || target.status('autoResume') === 'saving'}
            options={RESUME}
            onChange={(next) => target.set('autoResume', next)}
          />
          <SettingFeedback
            field="autoResume"
            current={RESUME.find((option) => option.id === value)?.label ?? value}
          />
        </div>
      </Section>
    </SetGroup>
  );
}

type AgentsProps = {
  focusCli?: AgentCli;
  onFocusCliSpent(): void;
  serverConnected: boolean;
  onDraftDirty(dirty: boolean): void;
  registerBack?(handler: (() => boolean) | null): void;
  navigate?(action: () => void): void;
};

export function LocalAgents({
  agentSetup,
  ...props
}: AgentsProps & { agentSetup: ReturnType<typeof useAgentSetup> }) {
  return (
    <AgentsContent {...props}>
      {(secondary) => (
        <AgentSetupGroup
          setup={agentSetup}
          connected={props.serverConnected}
          focusCli={props.focusCli}
          spendFocus={props.onFocusCliSpent}
          secondary={secondary}
          registerBack={props.registerBack}
        />
      )}
    </AgentsContent>
  );
}

export function RemoteAgents({ machineId, ...props }: AgentsProps & { machineId: string }) {
  const target = useSettingsTarget();
  return (
    <AgentsContent {...props}>
      {(secondary) => (
        <RemoteAgentSetup
          machineId={machineId}
          config={target.config}
          connected={props.serverConnected}
          focusCli={props.focusCli}
          spendFocus={props.onFocusCliSpent}
          secondary={secondary}
          registerBack={props.registerBack}
        />
      )}
    </AgentsContent>
  );
}

function AgentsContent({
  children,
  serverConnected,
  onDraftDirty,
  registerBack,
  navigate,
}: AgentsProps & { children(secondary: ReactNode): ReactNode }) {
  const target = useSettingsTarget();
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const openFile = useRef<HTMLButtonElement>(null);
  const fileHeading = useRef<HTMLHeadingElement>(null);
  useMarked(fileHeading, '.settings-page', 'data-agents-file', editing);
  const leaveFile = useCallback(() => {
    const close = () => {
      setEditing(false);
      requestAnimationFrame(() => openFile.current?.focus());
    };
    if (dirty && navigate) navigate(close);
    else close();
  }, [dirty, navigate]);
  const setFileDirty = useCallback(
    (next: boolean) => {
      setDirty(next);
      onDraftDirty(next);
    },
    [onDraftDirty],
  );
  useLayoutEffect(() => {
    if (editing) fileHeading.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (!editing || !registerBack) return;
    registerBack(() => {
      leaveFile();
      return true;
    });
    return () => registerBack(null);
  }, [editing, leaveFile, registerBack]);
  if (editing) {
    return (
      <div className="agents-file">
        <header className="settings__head">
          <button
            type="button"
            className="iconbtn iconbtn--rot"
            aria-label="Back to Agents"
            onClick={leaveFile}
          >
            <IconChevron size={16} />
          </button>
          <h1 ref={fileHeading} tabIndex={-1} className="settings__title">
            agents.json
          </h1>
        </header>
        <ConfigFileEditor
          file="agents"
          target={target}
          writable={serverConnected}
          onDirtyChange={setFileDirty}
        />
      </div>
    );
  }
  return children(
    <>
      {serverConnected && <ProjectEntries machineId={target.machine?.machineId ?? null} />}
      <ResumeAfterLimit connected={serverConnected} />
      <div className="agents-edit-file">
        <ItemRow
          name="Edit as file"
          control={
            <button
              type="button"
              className="agents-edit-file__link"
              ref={openFile}
              disabled={!serverConnected}
              onClick={() => setEditing(true)}
            >
              <IconDoc size={14} /> agents.json
            </button>
          }
        />
      </div>
    </>,
  );
}

export function LauncherProblem({
  machine,
  error,
  retry,
}: {
  machine: string | null;
  error: string;
  retry(): void;
}) {
  return (
    <ConflictLine machine={machine} state={{ kind: 'unread', message: error, onTryAgain: retry }} />
  );
}
