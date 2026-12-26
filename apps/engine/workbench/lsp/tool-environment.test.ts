import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type LspServerHandle,
  startLanguageServer,
} from '@conduit/node-support/workbench/lsp-server';
import type { Principal } from '@conduit/protocol/network/access';
import { afterEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { languageServerEnv } from './tool-environment';
import { createLanguageServers } from './window-lsp';

vi.mock('@conduit/node-support/workbench/lsp-server', { spy: true });
afterEach(() => {
  vi.unstubAllEnvs();
});

it('removes engine variables and tokens before probes and language server launch', () => {
  expect(
    languageServerEnv({
      PATH: 'test',
      HOME: 'home',
      CONDUIT_ENDPOINT: 'local',
      SECRET: 'hidden',
      AWS_ACCESS_KEY_ID: 'id',
      PASSPHRASE: 'pass',
      CREDENTIALS: 'hidden',
      APIKEY: 'hidden',
      PRIVATE_KEY: 'key',
      DATABASE_URL: 'dsn',
      SSH_AUTH_SOCK: 'sock',
      NODE_OPTIONS: 'option',
      OTHER: 'hidden',
      github_token: 'key',
      HC_TERMINAL_ID: 'id',
      Token: 'value',
      NODE_CHANNEL_FD: '3',
    }),
  ).toEqual({ PATH: 'test', HOME: 'home' });
});

it("gives only the owner's servers what their projects can depend on", () => {
  const go = { GOFLAGS: '-tags=x', GOPRIVATE: 'corp', GOPROXY: 'direct', CGO_CFLAGS: '-I/x' };
  const others = {
    'ProgramFiles(x86)': 'C:/x86',
    DOTNET_ROLL_FORWARD: 'Major',
    CONDA_PREFIX: '/conda',
    RUSTUP_TOOLCHAIN: 'nightly',
    CARGO_TARGET_DIR: '/target',
    OPENSSL_LIB_DIR: '/ssl',
    CC_x86_64: 'clang',
    LD_LIBRARY_PATH: '/lib',
    MISE_DATA_DIR: '/mise',
    NIX_CFLAGS_COMPILE: '-I/nix',
  };
  const ssh = { SSH_AUTH_SOCK: 's', SSH_AGENT_PID: '1', GIT_SSH: 'ssh', GIT_SSH_COMMAND: 'ssh -4' };
  const mine = { PATH: 'test', ...go, ...others, ...ssh };
  const project = {
    PROJECT_SDK_PATH: '/project/sdk',
    BINDGEN_EXTRA_CLANG_ARGS: '-I/project/include',
    SQLX_OFFLINE: 'true',
    PYO3_PYTHON: '/venv/bin/python',
    MAKEFLAGS: '-j4',
    VCPKG_ROOT: '/vcpkg',
    CARGO_REGISTRY_TOKEN: 'x',
    CARGO_REGISTRIES_CORP_TOKEN: 'x',
    CARGO_HTTP_PASSWORD: 'x',
    DOTNET_API_KEY: 'x',
    MISE_GITHUB_TOKEN: 'x',
    NIX_CONFIG: 'access-tokens = x',
    GOOGLE_APPLICATION_CREDENTIALS: 'x',
    GIT_CONFIG_VALUE_0: 'x',
    DATABASE_URL: 'x',
    AWS_ACCESS_KEY_ID: 'x',
  };
  const internal = {
    CONDUIT_ENDPOINT: 'x',
    conduit_user_xdg_captured: '1',
    ELECTRON_RUN_AS_NODE: '1',
    CHROME_CRASHPAD_PIPE_NAME: 'x',
    HC_TERMINAL_ID: 'x',
    NODE_CHANNEL_FD: '3',
    NODE_CHANNEL_SERIALIZATION_MODE: 'json',
    APPIMAGE: '/app/Conduit.AppImage',
  };
  const desktop = { ...mine, ...project, ...internal };
  expect(languageServerEnv(desktop, true)).toEqual({ ...mine, ...project });
  expect(languageServerEnv(desktop)).toEqual({ PATH: 'test' });
});

it('passes tool directories and proxy settings to probes and servers', () => {
  const tools = {
    GOBIN: '/go',
    ProgramFiles: 'tools',
    DOTNET_CLI_HOME: 'dotnet',
    HTTP_PROXY: 'http',
    https_proxy: 'https',
    NO_PROXY: 'localhost',
    ALL_PROXY: 'all',
  };
  expect(languageServerEnv({ ...tools, OTHER_PROXY: 'other', TOKEN: 'hidden' })).toEqual(tools);
});

it('keeps proxy endpoints but strips proxy credentials for starter probes and servers', () => {
  const env = {
    Http_Proxy: 'http://user:pass@proxy.example:8080',
    https_proxy: 'u:p@proxy.example:1234',
    ALL_PROXY: 'socks5://u:p@localhost:9000',
    NO_PROXY: 'localhost',
  };
  expect(languageServerEnv(env, false)).toEqual({
    Http_Proxy: 'http://proxy.example:8080',
    https_proxy: 'proxy.example:1234',
    ALL_PROXY: 'socks5://localhost:9000',
    NO_PROXY: 'localhost',
  });
  expect(languageServerEnv(env, true)).toEqual(env);
  expect(languageServerEnv({ HTTP_PROXY: 'https://user:pass@' }, false)).toEqual({});
});

it("never lets a guest share a server that has the owner's SSH agent", async () => {
  const root = testTempDir('env-root-');
  const bin = testTempDir('env-bin-');
  const userData = testTempDir('env-data-');
  const path = join(root, 'main.go');
  writeFileSync(path, '');
  for (const name of ['gopls', 'gopls.exe']) {
    writeFileSync(join(bin, name), '');
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(userData, 'workspace-trust.json'), JSON.stringify({ trusted: [root] }));
  vi.stubEnv('PATH', bin);
  vi.stubEnv('SSH_AUTH_SOCK', '/agent');
  vi.stubEnv('PROJECT_SDK_PATH', '/project/sdk');
  vi.stubEnv('CONDUIT_WB_INTERNAL', 'internal');
  const running: LspServerHandle = {
    pid: 1,
    loading: false,
    busy: false,
    onProgress() {},
    onExit() {},
    initialized: Promise.resolve(),
    exited: new Promise(() => {}),
    notify() {},
    request: () => new Promise(() => {}),
    stop: async () => {},
    killSync() {},
  };
  const start = vi.mocked(startLanguageServer).mockReturnValue(running);
  const host = createLanguageServers({
    userData,
    machine: () => 'here',
    access: {
      decide: (who, action) =>
        who.person === 'owner' || action === 'session.start'
          ? { ok: true, files: 'filtered' }
          : { ok: false, error: 'no_access' },
      onChanged: () => () => {},
    },
  });
  const doc = { type: 'lsp:open', languageId: 'go', path, text: '', version: 1 };
  const from = (person: string): Principal => ({ via: 'client', person, device: 'd' });
  try {
    for (const who of ['local', from('owner'), from('guest')] as const) {
      const client = host.open({ who, roots: () => [root], allow: () => true, emit: vi.fn() });
      await client.lsp(doc);
      await client.lsp({ type: 'lsp:visible', paths: [path] });
    }
    await vi.waitFor(() => expect(start.mock.calls.length).toBeGreaterThanOrEqual(3));
    const agents = start.mock.calls.map(([{ hostEnv }]) => hostEnv.SSH_AUTH_SOCK);
    expect(agents.slice(0, 3)).toEqual(['/agent', '/agent', undefined]);
    expect(start.mock.calls.map(([{ hostEnv }]) => hostEnv.PROJECT_SDK_PATH).slice(0, 3)).toEqual([
      '/project/sdk',
      '/project/sdk',
      undefined,
    ]);
    expect(
      start.mock.calls.every(([{ hostEnv }]) => hostEnv.CONDUIT_WB_INTERNAL === undefined),
    ).toBe(true);
  } finally {
    host.close();
  }
});
