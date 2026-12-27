import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  launchApp,
  logicalLines,
  openSession,
  phase,
  pollUntil,
  profileDir,
  showRightView,
} from '../../harness.mjs';
import { isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';
import { openAgentOnMachine, showMachines } from '../../helpers/dashboard.mjs';
import { signInLaunch, startDesktopSignIn } from '../../helpers/desktop-enrollment.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const ENROLLMENT_MS = 5_000;
const WAIT_MS = 25_000;
const PROJECT = 'Enrollment project';
const FILE = 'enrollment.txt';
const BEFORE = 'Original line';
const AFTER = 'First browser edit';
const evidence = {};
const protectedProject = process.env.CONDUIT_E2E_ENROLLMENT_PROTECTED_REPO === '1';
const captureDeltas = protectedProject || process.env.CONDUIT_E2E_ENROLLMENT_CAPTURE_DELTAS === '1';

async function observeRepoDeltas(page, origin) {
  await page.route(`${origin}/client.js`, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const branch = /else if\((\w+)\.type==="repoDelta"\)([^;]+);/;
    const captured = source.replace(
      branch,
      (_, message, statement) =>
        `else if(${message}.type==="repoDelta"){(window.__conduitRepoDeltas??=[]).push(${message});${statement};}`,
    );
    assert.notEqual(source, captured, 'The private web build is missing its repoDelta observation');
    await route.fulfill({ response, body: captured });
  });
}

function prepareRepository(repo) {
  mkdirSync(repo);
  writeFileSync(join(repo, FILE), BEFORE);
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q');
  git('add', FILE);
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Original',
  );
}

async function ownNetwork(page, name) {
  const dashboard = page.getByRole('navigation', { name: 'Dashboard', exact: true });
  await dashboard.getByRole('button', { name: /^People\b/ }).click();
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name, exact: true }) })
    .locator('[data-column="role"]')
    .getByText('Owner', { exact: true })
    .waitFor();
  const info = await page.evaluate(async () => {
    const account = await fetch('/v2/account').then((response) => response.json());
    const directory = await fetch('/v2/directory').then((response) => response.json());
    if (!account.ok || !directory.ok) return false;
    const owned = account.value.owned;
    return {
      name: account.value.name,
      ownsOne: owned.length === 1,
      itsNetwork: directory.value.networks.some(({ id }) => id === owned[0]?.id),
    };
  });
  assert.deepEqual(info, { name, ownsOne: true, itsNetwork: true });
}

async function typeAndInspect(page, folder, machine) {
  const { content } = await showMachines(page);
  await openAgentOnMachine(content, machine, PROJECT);
  const term = page.locator('.termpane:visible .xterm');
  await term.waitFor();
  const id = await page.locator('.termhost[data-sessionid]:visible').getAttribute('data-sessionid');
  assert(id, 'The browser did not open a remote terminal');
  await term.click();
  // The agent is the platform's system shell, cmd or bash, so the command is one both run alike.
  const command = `node -e "require('fs').writeFileSync('${FILE}','${AFTER}');console.log('BROWSER-'+'INPUT')"`;
  await page.keyboard.insertText(command);
  await page.keyboard.press('Enter');
  assert(
    await pollUntil(async () => {
      const lines = await logicalLines(page, id);
      return lines?.some((line) => line.trim() === 'BROWSER-INPUT');
    }, WAIT_MS),
    'The Desktop agent did not receive the browser command',
  );
  assert.equal(readFileSync(join(folder, FILE), 'utf8'), AFTER);
  evidence.browserInputReachedDesktop = true;
  evidence.gitStatus = execFileSync('git', ['status', '--porcelain=v1', '--', FILE], {
    cwd: folder,
    encoding: 'utf8',
  }).trimEnd();
  assert.equal(evidence.gitStatus, ` M ${FILE}`, 'Git did not see the browser edit');

  await showRightView(page, 'changes');
  const changes = page.locator('#right-pane[data-right-view="changes"]');
  const deltasBeforeRefresh = captureDeltas
    ? await page.evaluate(() => (window.__conduitRepoDeltas ?? []).length)
    : undefined;
  await changes.getByRole('button', { name: 'Refresh changes', exact: true }).click();
  try {
    if (protectedProject) {
      await page.waitForFunction(
        ({ id, start }) =>
          (window.__conduitRepoDeltas ?? [])
            .slice(start)
            .some(
              ({ sessionId, repos }) =>
                sessionId === id &&
                Object.values(repos).some(
                  ({ changes, refreshedAt }) => refreshedAt && changes?.length === 0,
                ),
            ),
        { id, start: deltasBeforeRefresh },
      );
      await changes.getByText('No changes', { exact: true }).waitFor();
      assert.equal(await changes.getByText(FILE, { exact: true }).count(), 0);
      evidence.protectedChangeHidden = true;
      return;
    }
    await changes.getByText(FILE, { exact: true }).click();
  } finally {
    if (captureDeltas) {
      evidence.changesPaneAfterRefresh = await changes.innerText();
      evidence.repoDeltas = await page.evaluate(
        (session) =>
          (window.__conduitRepoDeltas ?? []).filter(({ sessionId }) => sessionId === session),
        id,
      );
    }
  }
  assert(
    await pollUntil(
      () =>
        page.evaluate(
          ({ before, after }) =>
            (window.monaco?.editor.getDiffEditors() ?? []).some((editor) => {
              const model = editor.getModel();
              return model?.original.getValue() === before && model?.modified.getValue() === after;
            }),
          { before: BEFORE, after: AFTER },
        ),
      WAIT_MS,
    ),
    'The browser diff did not show the original and revised file',
  );
  evidence.browserDiffShown = true;
}

async function enroll({ launched, repo, cloud, browser }) {
  phase('start with a running Desktop shell and no account');
  const session = await openSession(launched.page, { path: repo });
  if (captureDeltas)
    evidence.desktopSession = await launched.page.evaluate((id) => {
      const { home, cwd, repos, activeRepoRoot } = window.__sessions.find((row) => row.id === id);
      return { home, cwd, repos, activeRepoRoot };
    }, session);
  await launched.page.evaluate(
    ({ id, name }) => window.agentDeck.post({ type: 'rename', id, name }),
    { id: session, name: PROJECT },
  );
  const signIn = await startDesktopSignIn(launched, cloud.origin, browser);
  await webAccount(
    'desktop-enrollment-browser',
    async ({ page, github, origin, newTab }) => {
      if (captureDeltas) await observeRepoDeltas(page, origin);
      phase('follow the real Desktop request through the loopback GitHub provider');
      const handoff = `${origin}/desktop/${signIn.id}`;
      await page.goto(handoff);
      await github.click();
      await page.waitForURL(handoff);
      const approve = page.getByRole('button', { name: 'Continue as Owner', exact: true });
      await page.getByRole('heading', { name: /^Add .+ to your network\?$/ }).waitFor();

      const other = await newTab();
      try {
        await ownNetwork(other, 'Owner');
        evidence.githubPersonalNetwork = true;
        const { content } = await showMachines(other);
        const card = content.locator('.machine-row');
        assert.equal(await card.count(), 0, 'The machine appeared before Desktop enrollment');

        phase('approve and enter the displayed fallback code');
        await approve.click();
        const code = await page.locator('output[aria-label="Code"]').textContent();
        assert(code, 'The handoff did not display a code');
        await signIn.codeBox.click();
        await launched.page.keyboard.insertText(code);
        await launched.page.getByRole('button', { name: 'Use this code', exact: true }).click();
        const [visibleAt, complete] = await Promise.all([
          card.waitFor({ timeout: WAIT_MS }).then(() => performance.now()),
          pollUntil(
            async () => {
              const { value } = await signIn.status();
              return value.state === 'signed-in' ? performance.now() : false;
            },
            WAIT_MS,
            25,
          ),
        ]);
        assert(complete, 'Desktop did not complete sign-in');
        const elapsed = Math.max(0, visibleAt - complete);
        assert(elapsed <= ENROLLMENT_MS, `Machine appeared after ${elapsed.toFixed(0)} ms`);
        evidence.machineVisibleAfterDesktopMs = Math.round(elapsed);
        const name = await card.getAttribute('data-name');
        assert(name, 'The enrolled machine card did not have a name');

        phase('open the browser Dashboard, type into the agent, and view the diff');
        await page.goto(origin);
        await typeAndInspect(page, repo, name);
      } finally {
        await other.close();
      }
    },
    cloud,
  );
}

const userData = profileDir('desktop-enrollment-first-run');
const projectData = profileDir('desktop-enrollment-project');
const repo = join(protectedProject ? userData : projectData, PROJECT);
let code = 0;
let launched;
let cloud;
try {
  const { env } = isolatedHome(userData);
  prepareRepository(repo);
  cloud = await webCloud(userData, { bothProviders: true });
  const browser = signInLaunch(userData);
  launched = await launchApp({
    userDataDir: userData,
    openFolder: false,
    extraArgs: browser.extraArgs,
    env: { ...env, ...browser.env, CONDUIT_E2E: '1', CONDUIT_CLOUD_ORIGIN: cloud.origin },
  });
  let enrollmentFailure;
  try {
    await enroll({ launched, repo, cloud, browser });
  } catch (error) {
    enrollmentFailure = error;
  }

  phase('a different new account arrives through Google');
  await webAccount(
    'google-first-run-browser',
    async ({ page, origin }) => {
      await page.getByRole('link', { name: 'Continue with Google', exact: true }).click();
      await page.waitForURL(`${origin}/`);
      await ownNetwork(page, 'GoogleUser');
      evidence.googlePersonalNetwork = true;
    },
    cloud,
    'GoogleUser',
  );
  if (enrollmentFailure) throw enrollmentFailure;
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  const artifacts = process.env.E2E_ARTIFACT_DIR;
  if (artifacts) {
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(
      join(artifacts, 'desktop-enrollment-measurements.json'),
      JSON.stringify(evidence, null, 2),
    );
  }
  await launched?.cleanup();
  await cloud?.close();
}
await finishScenario(code);
