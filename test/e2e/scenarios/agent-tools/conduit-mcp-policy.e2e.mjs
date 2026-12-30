/**
 * conduit-mcp-policy — tool policies end to end (spec docs/specs/archive/2026-10-30-conduit-mcp-tool-policy.md
 * §2, §7; plan T3.3). Two fake agents, A and B, so the real shim, gate, call flow and approval
 * card are in the path:
 *   - off: the global layer drops open_session from A's live tool list, and a call is refused;
 *   - ask: the card shows in A's window without taking focus, the footer counts it, A's row reads
 *     Needs you, and Deny,
 *     Approve and Always for this session each end the call as they say;
 *   - a double-click on Deny over two asks answers one: the buttons stay put as the card swaps
 *     to the next ask (no pager, shorter summary), read disabled for the guard, and no click
 *     reaches the app behind the card (QA L2, L3);
 *   - the footer's need-you button focuses the card and Esc hands focus back, answering nothing;
 *   - viewing: open_file from A while B is on screen is refused and opens nothing;
 *   - move:no: a focus:true open leaves A on screen;
 *   - a CLI's notifications/cancelled removes the card and gets no reply;
 *   - a reload cancels an ask that needs its session on screen (reply `cancelled`) and leaves no card
 *     or toast behind; with when: always the same ask comes back after the reload, and Approve runs it.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, phase, removeDir, rowLabel, runScenario, typeLine } from '../../harness.mjs';
import { waitBellAttention } from '../../helpers/attention-footer-helpers.mjs';
import {
  activeSessionId,
  askAnswerControl,
  callTool,
  clickAskAnswer,
  FAKE_AGENT_ID,
  fakeAgentProfile,
  mcpState,
  openFake,
  records,
  resultAfter,
  sessions,
  setGlobalPolicy,
  setSessionPolicy,
  sleep,
  startCall,
  tapMcp,
  toolsSeen,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';

const errCode = (r) => r?.error?.code;

await runScenario(
  'conduit-mcp-policy',
  async ({ page, log }) => {
    await tapMcp(page);
    const temp = (label) => mkdtempSync(join(tmpdir(), `conduit-mcp-policy-${label}-`));
    const dirA = temp('a');
    const dirB = temp('b');
    const target = temp('target');
    // Long enough that its summary wraps where the short one doesn't (QA L2).
    const longTarget = temp(`target-${'long-summary-'.repeat(6)}`);
    writeFileSync(join(dirA, 'fixture.txt'), 'policy fixture\n');

    const makeActive = async (sessionId) => {
      await page
        .locator(
          `[data-agent-tree] .session[data-sessionid="${sessionId}"] [data-agent-action="select"]`,
        )
        .click();
      assert(
        await until(async () => (await activeSessionId(page)) === sessionId, 5_000),
        `${sessionId} never became active`,
      );
    };
    const card = page.locator('.askcard');
    const waitCard = async (agent) => {
      await card.waitFor({ timeout: 10_000 });
      const name = (await sessions(page)).find((s) => s.id === agent.sessionId)?.name;
      const title = await card.locator('.askcard__title').textContent();
      const wants = await card.locator('.askcard__summary').textContent();
      assert(
        title === name && wants?.startsWith('Open a '),
        `card: ${JSON.stringify({ title, name, wants })}`,
      );
    };
    const openArgs = (focus) => ({ path: target, agent: FAKE_AGENT_ID, focus });

    phase('setup');
    const a = await openFake(page, dirA);
    const b = await openFake(page, dirB);
    await makeActive(a.sessionId);

    phase('off');
    await setGlobalPolicy(page, 'open_session', { access: 'off' });
    assert(
      await until(() => !toolsSeen(a.sessionId).includes('open_session'), 15_000),
      `A still lists open_session: ${JSON.stringify(toolsSeen(a.sessionId))}`,
    );
    assert(records(a.sessionId, 'LIST_CHANGED').length > 0, 'A never got tools/list_changed');
    const off = await callTool(page, a.sessionId, 'open_session', openArgs(false));
    assert(errCode(off) === 'tool_disabled', `off: ${JSON.stringify(off)}`);
    log('off refuses tool_disabled ✓');

    phase('ask deny');
    // Worker's own open_session is ask · viewing · move yes, so restoring the default is all inherit.
    await setGlobalPolicy(page, 'open_session', {
      access: 'inherit',
      when: 'inherit',
      move: 'inherit',
    });
    assert(
      await until(() => toolsSeen(a.sessionId).includes('open_session'), 15_000),
      'A never re-listed open_session',
    );
    const count = (await sessions(page)).length;
    let before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await waitCard(a);
    assert(
      !(await page.evaluate(() => !!document.activeElement?.closest('.askcard'))),
      'the card took focus on arrival',
    );
    await waitBellAttention(page, 1, 'approval appears in the bell');
    await page.locator('.needs-bell').click();
    const focusIn = (sel) => page.evaluate((s) => !!document.activeElement?.closest(s), sel);
    await page
      .locator('.needs-dialog')
      .getByRole('option', { name: /^Approve,.*fake-1/ })
      .click();
    await page.getByRole('button', { name: 'Show approval card', exact: true }).click();
    assert(await until(() => focusIn('.askcard'), 5_000), 'the bell did not focus the card');
    await page.keyboard.press('Escape');
    assert(
      await until(
        async () => !(await focusIn('.askcard')) && (await focusIn('.needs-bell')),
        5_000,
      ),
      'Esc did not return focus to the bell',
    );
    assert((await card.count()) === 1, 'Esc answered or closed the card');
    log('footer → card → Esc ✓');
    // The pending ask marks its caller's row Needs you (its old inline ask button is gone).
    assert(
      await until(
        async () => ((await rowLabel(page, a.sessionId)) ?? '').includes(', Needs you'),
        5_000,
      ),
      `A's row: ${await rowLabel(page, a.sessionId)}`,
    );
    await clickAskAnswer(page, 'deny');
    const denied = await resultAfter(a.sessionId, before, 10_000);
    assert(errCode(denied) === 'denied', `deny: ${JSON.stringify(denied)}`);
    await card.waitFor({ state: 'detached', timeout: 5_000 });
    assert((await sessions(page)).length === count, 'a denied open still created a session');
    log('ask → deny ✓');

    phase('ask approve');
    before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await waitCard(a);
    await clickAskAnswer(page, 'approve');
    const approved = await resultAfter(a.sessionId, before, 15_000);
    assert(approved?.session_id, `approve: ${JSON.stringify(approved)}`);
    assert(
      await until(
        async () => (await sessions(page)).some((s) => s.id === approved.session_id),
        10_000,
      ),
      'the approved session never reached the renderer',
    );
    log('ask → approve ✓');

    phase('double-click two asks');
    await page.evaluate(() => {
      window.__policyAsks = [];
      window.__permissionResults = [];
      window.__offPermissionProbe = window.agentDeck.subscribe((message) => {
        if (message.type === 'mcp:ask') window.__policyAsks.push(message);
        if (message.type === 'mcp:permissionResult') window.__permissionResults.push(message);
      });
    });
    const tabBefore = await page.evaluate(
      () =>
        document
          .querySelector('.tabbar [role="tab"][aria-selected="true"]')
          ?.getAttribute('data-tabid') ?? null,
    );
    const first = await startCall(page, a.sessionId, 'open_session', {
      path: longTarget,
      agent: FAKE_AGENT_ID,
      focus: false,
    });
    await waitCard(a);
    await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await page.locator('.askcard', { hasText: '1 of 2' }).waitFor({ timeout: 10_000 });
    const ids = await page.evaluate(() => window.__policyAsks.map((ask) => ask.askId));
    assert(
      ids.length === 2 && ids[0] !== ids[1],
      `expected two distinct ask IDs: ${JSON.stringify(ids)}`,
    );
    const commitDeny = await askAnswerControl(page, 'deny');
    await page.evaluate(() => {
      window.__behindCard = [];
      window.__cardPresses = [];
      window.__guardStates = [];
      window.__pressProbe = (e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('.askcard')) {
          const button = target.closest('button');
          window.__cardPresses.push({
            text: button?.textContent?.trim() ?? '',
            disabled: button?.disabled ?? null,
          });
        } else window.__behindCard.push(target ? `${target.tagName}.${target.className}` : 'null');
      };
      window.__guardProbe = new MutationObserver(() => {
        const summary = document.querySelector('.askcard__summary')?.textContent ?? '';
        const button = [
          ...document.querySelectorAll('.askcard .permissions-request-body button'),
        ].find((item) => item.textContent.trim() === 'Allow once');
        if (button) window.__guardStates.push({ summary, disabled: button.disabled });
      });
      window.__guardProbe.observe(document.querySelector('.askcard'), {
        subtree: true,
        childList: true,
        attributes: true,
      });
      document.addEventListener('click', window.__pressProbe, { capture: true });
    });
    await commitDeny.dblclick();
    const firstDenied = await resultAfter(a.sessionId, first, 10_000);
    assert(
      errCode(firstDenied) === 'denied',
      `double-click first ask: ${JSON.stringify(firstDenied)}`,
    );
    assert(
      await until(
        async () => (await page.locator('.askcard__summary').textContent())?.includes(target),
        5_000,
      ),
      'the second ask did not appear',
    );
    assert(
      await until(
        () =>
          page.evaluate(
            (id) =>
              window.__permissionResults.some(
                (result) => result.requestId === id && result.ok === true,
              ),
            ids[0],
          ),
        5_000,
      ),
      'no typed permission result for first ask',
    );
    const probe = await page.evaluate(() => ({
      presses: window.__cardPresses,
      behind: window.__behindCard,
      guards: window.__guardStates,
      results: window.__permissionResults,
    }));
    assert(
      probe.presses.some((press) => press.text === 'Deny' && press.disabled === false),
      `no enabled first deny click: ${JSON.stringify(probe.presses)}`,
    );
    assert(
      probe.behind.length === 0,
      `a press reached the app behind the card: ${JSON.stringify(probe.behind)}`,
    );
    assert(
      probe.guards.some(
        (state) =>
          state.summary.includes(target) && !state.summary.includes(longTarget) && state.disabled,
      ),
      `the sibling never showed disabled answer controls: ${JSON.stringify(probe.guards)}`,
    );
    assert(
      probe.results.some((result) => result.requestId === ids[0] && result.ok === true),
      `no typed permission result for first ask: ${JSON.stringify(probe.results)}`,
    );
    assert(
      !probe.results.some((result) => result.requestId === ids[1]),
      `double-click answered the sibling: ${JSON.stringify(probe.results)}`,
    );
    assert(
      records(a.sessionId, 'RESULT').length === first + 1,
      'the second agent call already settled',
    );
    assert(
      (await page.evaluate(
        () =>
          document
            .querySelector('.tabbar [role="tab"][aria-selected="true"]')
            ?.getAttribute('data-tabid') ?? null,
      )) === tabBefore,
      'the active tab changed',
    );
    await page.evaluate(() => {
      document.removeEventListener('click', window.__pressProbe, { capture: true });
      window.__guardProbe.disconnect();
    });
    await page
      .getByRole('button', { name: 'Allow once', exact: true })
      .waitFor({ state: 'visible' });
    assert(
      await until(
        async () =>
          !(await card.getByRole('button', { name: 'Allow once', exact: true }).isDisabled()),
        5_000,
      ),
      'sibling controls did not re-enable',
    );
    await clickAskAnswer(page, 'deny');
    const secondDenied = await resultAfter(a.sessionId, first + 1, 10_000);
    assert(errCode(secondDenied) === 'denied', `second ask: ${JSON.stringify(secondDenied)}`);
    assert(
      await until(
        () =>
          page.evaluate(
            (id) =>
              window.__permissionResults.some(
                (result) => result.requestId === id && result.ok === true,
              ),
            ids[1],
          ),
        5_000,
      ),
      'no typed permission result for second ask',
    );
    await card.waitFor({ state: 'detached', timeout: 5_000 });
    await page.evaluate(() => window.__offPermissionProbe());
    log('double-click settles only the first ask; sibling guarded and separately answerable ✓');

    phase('always');
    await makeActive(a.sessionId);
    before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await waitCard(a);
    await clickAskAnswer(page, 'always');
    const always = await resultAfter(a.sessionId, before, 15_000);
    assert(always?.session_id, `always: ${JSON.stringify(always)}`);
    // Always is a session grant now, not a session-layer write (plan C9).
    const grantOf = async () =>
      (await mcpState(page))?.policy?.grants?.find(
        (g) =>
          g.state === 'active' &&
          g.tool === 'open_session' &&
          g.who.kind === 'session' &&
          g.who.sessionId === a.sessionId &&
          g.on.kind === 'anywhere' &&
          g.for === 'session-end',
      );
    assert(
      await until(async () => (await grantOf()) !== undefined, 5_000),
      `A's grants: ${JSON.stringify((await mcpState(page))?.policy?.grants)}`,
    );
    const sessionLayer = (await mcpState(page))?.policy?.legacy?.sessions?.[a.sessionId];
    assert(
      sessionLayer?.open_session?.access !== 'on',
      `Always wrote the session layer: ${JSON.stringify(sessionLayer)}`,
    );
    before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    const quiet = await until(async () => (await card.count()) > 0, 1_000);
    assert(!quiet, 'a card showed after Always for this session');
    const unasked = await resultAfter(a.sessionId, before, 15_000);
    assert(unasked?.session_id, `after Always: ${JSON.stringify(unasked)}`);
    log('Always grants this session and stops asking ✓');

    phase('viewing refusal');
    await makeActive(b.sessionId);
    const hidden = await callTool(page, a.sessionId, 'open_file', { path: 'fixture.txt' });
    assert(errCode(hidden) === 'caller_not_visible', `open_file: ${JSON.stringify(hidden)}`);
    await sleep(1_000);
    const tabs = await page.locator('.tabbar [role="tab"]', { hasText: 'fixture.txt' }).count();
    assert(tabs === 0, 'a refused open_file still opened a tab');
    assert((await activeSessionId(page)) === b.sessionId, 'the refusal moved the view');
    log('viewing refuses caller_not_visible ✓');

    phase('move:no');
    await makeActive(a.sessionId);
    await setSessionPolicy(page, a.sessionId, 'open_session', { move: 'no' });
    const stay = await callTool(page, a.sessionId, 'open_session', openArgs(true));
    assert(stay?.session_id, `move:no open: ${JSON.stringify(stay)}`);
    // A focus switch would land within a frame of the state; give it well over that.
    await sleep(1_500);
    assert(
      (await activeSessionId(page)) === a.sessionId,
      `move:no moved the view to ${await activeSessionId(page)}`,
    );
    log('move:no keeps A on screen ✓');

    phase('CLI cancel');
    // Asking again means revoking the Always grant; the session layer never held access:on.
    const grant = await grantOf();
    const revoked = await page.evaluate(
      ({ grantId, ms }) =>
        new Promise((resolve, reject) => {
          window.__policyReq = (window.__policyReq ?? 900_000) + 1;
          const requestId = window.__policyReq;
          const timer = setTimeout(() => {
            off();
            reject(new Error(`mcp:revokeGrant ${grantId}: no mcp:policyResult in ${ms} ms`));
          }, ms);
          const off = window.agentDeck.subscribe((m) => {
            if (m.type !== 'mcp:policyResult' || m.requestId !== requestId) return;
            clearTimeout(timer);
            off();
            resolve(m.ok);
          });
          window.agentDeck.post({ type: 'mcp:revokeGrant', requestId, grantId });
        }),
      { grantId: grant.id, ms: 10_000 },
    );
    assert(revoked, `mcp:revokeGrant refused ${grant.id}`);
    assert(
      await until(async () => (await grantOf()) === undefined, 5_000),
      'the Always grant is still active after revoking it',
    );
    const beforeCancel = (await sessions(page)).length;
    before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await waitCard(a);
    await typeLine(page, a.sessionId, 'cancel');
    assert(
      await until(() => records(a.sessionId, 'CANCEL').length > 0, 5_000),
      'the fake never sent notifications/cancelled',
    );
    await card.waitFor({ state: 'detached', timeout: 5_000 });
    const replied = await resultAfter(a.sessionId, before, 2_000);
    assert(replied === null, `a cancelled request got a reply: ${JSON.stringify(replied)}`);
    assert((await sessions(page)).length === beforeCancel, 'a cancelled ask created a session');
    log('CLI cancel removes the card, no reply ✓');

    phase('reload cancels');
    before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await waitCard(a);
    await page.reload();
    await page.locator('.session').first().waitFor({ timeout: 15_000 });
    await tapMcp(page);
    const reset = await resultAfter(a.sessionId, before, 10_000);
    assert(errCode(reset) === 'cancelled', `reload: ${JSON.stringify(reset)}`);
    await sleep(2_000);
    assert((await card.count()) === 0, 'a card survived the reload');
    const toasts = await page.locator('.toast', { hasText: 'Request from' }).count();
    assert(toasts === 0, 'the reloaded window toasted a request it never showed');
    log('reload cancels with reply cancelled ✓');

    phase('an always ask outlives a reload');
    await setSessionPolicy(page, a.sessionId, 'open_session', { when: 'always' });
    const beforeReload = (await sessions(page)).length;
    before = await startCall(page, a.sessionId, 'open_session', openArgs(false));
    await waitCard(a);
    await page.reload();
    await page.locator('.session').first().waitFor({ timeout: 15_000 });
    await tapMcp(page);
    await waitCard(a);
    assert((await card.count()) === 1, 'the reload doubled the card');
    await clickAskAnswer(page, 'approve');
    const kept = await resultAfter(a.sessionId, before, 15_000);
    assert(kept && !errCode(kept), `approved after a reload: ${JSON.stringify(kept)}`);
    assert(
      await until(async () => (await sessions(page)).length === beforeReload + 1, 10_000),
      'the approved ask opened no session',
    );
    log('an always ask comes back after a reload and runs once approved ✓');

    phase('cleanup');
    // The sessions hold their folders as cwd; close them before removing the folders.
    for (const s of await sessions(page)) {
      await page.evaluate((id) => window.agentDeck.post({ type: 'kill', id }), s.id);
    }
    assert(
      await until(async () => (await sessions(page)).length === 0, 15_000),
      'sessions survived kill',
    );
    for (const d of [dirA, dirB, target]) await removeDir(d, { budgetMs: 10_000 });
  },
  { userDataDir: fakeAgentProfile('policy') },
);
