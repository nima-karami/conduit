import { matchesGlob } from 'node:path';

const healthInputs = [
  'test/e2e/ci/ci-main-health.mjs',
  'test/e2e/ci/ci-artifact.mjs',
  'test/e2e/ci/ci-mac-proof.mjs',
  'test/e2e/ci/ci-mac-restart.mjs',
];

export const jobPaths = {
  installation: [
    ...healthInputs,
    '.github/workflows/network-install.yml',
    'apps/cloud/**',
    'apps/web/**',
    'apps/engine/**',
    'apps/desktop/packaging/**',
    'packages/runtime/**',
    'packages/protocol/**',
    'packages/workspace/**',
    'tools/installer/**',
    'tools/build/build-lite.mjs',
    'tools/build/bundle-boundaries.mjs',
    'tools/build/build-network.mjs',
    'tools/verification/network-deployment-proof.mjs',
    'tools/verification/network-gate.mjs',
    'package.json',
    'package-lock.json',
  ],
  'linux-native': [
    ...healthInputs,
    '.github/workflows/linux-native.yml',
    'apps/desktop/packaging/fetch-runtime.mjs',
    'packages/runtime/runtime-pins.json',
    'apps/desktop/main/**',
    'apps/desktop/preload/**',
    'tools/build/esbuild.mjs',
    'build/cloud.json',
    'tools/build/bundle-boundaries.mjs',
    'package-lock.json',
    'package.json',
    'apps/desktop/packaging/electron-builder.json',
    'packages/node-support/**',
    'packages/protocol/**',
    'packages/runtime/**',
    'packages/ui/**',
    'apps/engine/**',
    'packages/workspace/**',
    'packages/git/**',
    'test/e2e/c2-auth.mjs',
    'test/e2e/c2-peer.mjs',
    'test/e2e/scenarios/agent-tools/conduit-agent-setup.e2e.mjs',
    'test/e2e/helpers/conduit-mcp-helpers.mjs',
    'test/e2e/coverage-capture.mjs',
    'test/e2e/failure-artifacts.mjs',
    'test/e2e/helpers/engine-process.mjs',
    'test/e2e/helpers/lsp-fixture.mjs',
    'test/e2e/scenarios/code-intelligence/lsp-engine-restart.e2e.mjs',
    'test/e2e/scenarios/app-platform/file-manager-integration.e2e.mjs',
    'test/e2e/fixtures/**',
    'test/fixtures/plan-identity.md',
    'test/fixtures/sample.pdf',
    'test/e2e/goto-matrix.mjs',
    'test/e2e/harness*.mjs',
    'test/e2e/hc-binary.mjs',
    'test/e2e/hc-pins.mjs',
    'test/e2e/hidden-window-frames.mjs',
    'test/e2e/keep-env.mjs',
    'test/e2e/load-playwright.mjs',
    'test/e2e/local-guard.mjs',
    'test/e2e/helpers/mac-process-helpers.mjs',
    'test/e2e/main-process-patch.mjs',
    'test/e2e/helpers/middle-click-fixture.mjs',
    'test/e2e/helpers/changes-fixture.mjs',
    'test/e2e/helpers/sample-project.mjs',
    'test/e2e/scenarios/document-navigation/middle-click-terminal.e2e.mjs',
    'test/e2e/helpers/nav-history-fixture.mjs',
    'test/e2e/helpers/net-helpers.mjs',
    'test/e2e/scenarios/app-platform/paste-linux.e2e.mjs',
    'test/e2e/helpers/permissions-policy-helpers.mjs',
    'test/e2e/helpers/policy-assignment-helpers.mjs',
    'test/e2e/helpers/select-helpers.mjs',
    'test/e2e/platform*.mjs',
    'test/e2e/scenarios/app-platform/primary-selection-close.e2e.mjs',
    'test/e2e/pointer-arrives.mjs',
    'test/e2e/proc-table.mjs',
    'test/e2e/run-smoke.mjs',
    'test/e2e/scenario-catalog.mjs',
    'test/e2e/smoke-select.mjs',
    'test/integration/packages/ensure-server-process.test.ts',
    'tsconfig.json',
    'packages/client/editor/doc-tabs.tsx',
    'packages/client/terminal/terminal-pane.tsx',
    'packages/client/middle-click.ts',
    'packages/client/terminal/terminal-paste.ts',
  ],
  'mac-e2e': [
    ...healthInputs,
    '.github/workflows/mac-e2e.yml',
    'apps/desktop/assets/mac/**',
    'apps/desktop/packaging/fetch-runtime.mjs',
    'packages/runtime/runtime-pins.json',
    'apps/desktop/main/shell/app-menu.ts',
    'apps/desktop/main/shell/dock.ts',
    'apps/desktop/main/shell/mac-lifecycle.ts',
    'apps/desktop/main/main.ts',
    'apps/desktop/main/shell/menu-states.ts',
    'apps/desktop/main/shell/needs-counts.ts',
    'apps/desktop/main/files/open-file-intake.ts',
    'apps/desktop/preload/index.ts',
    'apps/desktop/main/shell/status-item.ts',
    'apps/desktop/main/terminal/terminal-host.ts',
    'apps/desktop/main/updater.ts',
    'apps/desktop/main/shell/window-chrome.ts',
    'tools/build/esbuild.mjs',
    'tools/build/bundle-boundaries.mjs',
    'package-lock.json',
    'package.json',
    'apps/desktop/packaging/electron-builder.json',
    'packages/node-support/**',
    'packages/runtime/**',
    'packages/ui/**',
    'apps/desktop/main/workbench/close-guard.ts',
    'packages/workspace/contracts/hc.ts',
    'packages/workspace/contracts/mac-shell.ts',
    'packages/workspace/runtime/instance-names.ts',
    'packages/client/workbench/platform-words.ts',
    'packages/workspace/tray/tray-counts.ts',
    'packages/workspace/tray/tray-view.ts',
    'test/e2e/helpers/attention-footer-helpers.mjs',
    'test/e2e/helpers/auto-save-helpers.mjs',
    'test/e2e/c2-auth.mjs',
    'test/e2e/c2-peer.mjs',
    'test/e2e/coverage-capture.mjs',
    'test/e2e/failure-artifacts.mjs',
    'test/e2e/fixtures/echo-probe.cjs',
    'test/e2e/fixtures/keep-env.mjs',
    'test/e2e/fixtures/stub-gopls.cjs',
    'test/e2e/goto-matrix.mjs',
    'test/e2e/harness*.mjs',
    'test/e2e/hc-binary.mjs',
    'test/e2e/hidden-window-frames.mjs',
    'test/e2e/keep-env.mjs',
    'test/e2e/load-playwright.mjs',
    'test/e2e/local-guard.mjs',
    'test/e2e/scenarios/**/mac-*.e2e.mjs',
    'test/e2e/scenario-catalog.mjs',
    'test/e2e/helpers/lsp-fixture.mjs',
    'test/e2e/helpers/mac-*-helpers.mjs',
    'test/e2e/main-process-patch.mjs',
    'test/e2e/platform*.mjs',
    'test/e2e/pointer-arrives.mjs',
    'test/e2e/proc-table.mjs',
    'test/e2e/run-smoke.mjs',
    'test/e2e/smoke-select.mjs',
    'test/e2e/helpers/tray-helpers.mjs',
    'packages/client/shell/app-bar.tsx',
    'packages/client/release-notes/update-card.tsx',
    'packages/client/menu-bridge.ts',
    'packages/client/overlays/overlay-store.ts',
    'packages/client/shortcuts.ts',
  ],
  'mac-remote': [
    ...healthInputs,
    '.github/workflows/mac-remote.yml',
    'apps/desktop/packaging/fetch-runtime.mjs',
    'packages/runtime/runtime-pins.json',
    'tools/build/esbuild.mjs',
    'build/cloud.json',
    'tools/build/bundle-boundaries.mjs',
    'package-lock.json',
    'package.json',
    'apps/desktop/packaging/electron-builder.json',
    'packages/node-support/**',
    'packages/protocol/**',
    'packages/runtime/**',
    'apps/engine/**',
    'packages/workspace/**',
    'packages/git/**',
    'apps/engine/network/remote-operations/agent-setup-commands.test.ts',
    'apps/engine/sessions/cwd-reporting-bash.test.ts',
    'packages/workspace/network/fs-deny.test.ts',
  ],
  'mac-update': [
    ...healthInputs,
    '.github/workflows/mac-update.yml',
    'apps/desktop/packaging/fetch-runtime.mjs',
    'apps/desktop/packaging/mac-sign*',
    'packages/runtime/runtime-pins.json',
    'apps/desktop/main/deb-install-failure.ts',
    'apps/desktop/main/shell/mac-lifecycle.ts',
    'apps/desktop/main/preview-feed.ts',
    'apps/desktop/main/relaunch.ts',
    'apps/desktop/main/updater.ts',
    'package-lock.json',
    'package.json',
    'apps/desktop/packaging/electron-builder.json',
    'test/e2e/mac-installed-app.mjs',
    'test/e2e/helpers/mac-process-helpers.mjs',
    'test/e2e/mac-signed-update.mjs',
    'test/e2e/proc-table.mjs',
    'tools/release/mac-environment.mjs',
    'tools/release/mac-keychain.mjs',
    'tools/release/mac-signing-cert.mjs',
    'tools/release/mac-test-build.mjs',
    'packages/client/release-notes/update-card.tsx',
    'packages/node-support/start-process.ts',
    'packages/workspace/contracts/version-order.ts',
    'packages/workspace/workbench/changelog.ts',
  ],
};

const areasWithoutPlatformJobs = {
  'packages/assets': 'Shared artwork and fonts are covered by their consumers and Storybook.',
  'packages/test-support': 'Test fixtures and helpers are covered by their consuming suites.',
};
const workspaceArea = (path) => path.match(/^(?:apps|packages)\/[^/]+(?=\/)/)?.[0];
const platformAreas = new Set(
  Object.values(jobPaths).flatMap((paths) => paths.flatMap((path) => workspaceArea(path) ?? [])),
);

export function classifiesPlatformArea(area) {
  return platformAreas.has(area) || Object.hasOwn(areasWithoutPlatformJobs, area);
}

const testOrDoc = /\.(?:test|stories)\.[jt]sx?$|\.md$/i;

const ownTests = {
  installation: [
    'apps/engine/workbench/files/trash-system.test.ts',
    'apps/engine/network/session/services.test.ts',
    'apps/engine/cli/**',
    'tools/installer/**',
  ],
};

function matchesInput(job, paths, file) {
  if (
    /\.test\.tsx?$/.test(file) &&
    (ownTests[job] ?? []).some((pattern) => matchesGlob(file, pattern))
  )
    return true;
  if (testOrDoc.test(file)) return paths.includes(file);
  return paths.some((pattern) => matchesGlob(file, pattern));
}

export function hasPlatformOwner(file) {
  return (
    file === 'test/README.md' ||
    Object.hasOwn(areasWithoutPlatformJobs, workspaceArea(file)) ||
    Object.entries(jobPaths).some(([job, paths]) => matchesInput(job, paths, file))
  );
}

export function selectJobs(files, full) {
  const unknown = files.find((file) => {
    const area = workspaceArea(file);
    return area && !testOrDoc.test(file) && !classifiesPlatformArea(area);
  });
  const jobs = {};
  const jobReasons = {};
  for (const [job, paths] of Object.entries(jobPaths)) {
    const input = files.find((file) => matchesInput(job, paths, file));
    jobs[job] = full || Boolean(unknown || input);
    jobReasons[job] = unknown
      ? `Unclassified product area: ${unknown}`
      : full
        ? 'Full selection.'
        : (input ?? 'No matching input.');
  }
  return { jobs, jobReasons };
}
