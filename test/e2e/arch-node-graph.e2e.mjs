/**
 * arch-node-graph (slice F) — drives the REAL architecture canvas: add a typed port, undo/redo it,
 * rename it, and wire two ports together, observing the live doc via window.__archDoc (a read-only
 * snapshot, like the harness's window.__sessions). Runs HIDDEN. This crosses the view↔model↔undo
 * boundary a unit test can't.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, closeApp, finishScenario, launchApp, makeLog, openSession } from './harness.mjs';

const log = makeLog('arch-node-graph');

/** Resolves true once `file` is gone — event-driven off the parent dir, bounded by `ms`. */
function waitGone(file, dir, ms) {
  return new Promise((resolve) => {
    const watcher = watch(dir, () => {
      if (!existsSync(file)) done(true);
    });
    const deadline = setTimeout(() => done(!existsSync(file)), ms);
    function done(v) {
      clearTimeout(deadline);
      watcher.close();
      resolve(v);
    }
    if (!existsSync(file)) done(true);
  });
}

// Use a throwaway project so the canvas seeds clean and never mutates the repo's own
// .conduit/architecture.json (applyDoc persists to the active project).
const tmpProject = mkdtempSync(join(tmpdir(), 'conduit-arch-'));
// Create .conduit up front so the host's proposal watcher (armed when the canvas opens) is watching
// the dir before the proposal-review step writes architecture.proposed.json into it (issue #1).
mkdirSync(join(tmpProject, '.conduit'), { recursive: true });

let launched;
try {
  launched = await launchApp();
  const { app, page } = launched;
  await openSession(page, { path: tmpProject });

  // Open the architecture canvas via the command palette. Retried because on a saturated machine
  // the palette/shortcut occasionally doesn't register (env flake, not a product bug).
  await page
    .locator('.xterm-helper-textarea')
    .first()
    .waitFor({ state: 'attached', timeout: 20000 });
  let opened = false;
  for (let attempt = 0; attempt < 4 && !opened; attempt++) {
    await page
      .locator('.xterm-helper-textarea')
      .first()
      .focus()
      .catch(() => {});
    await page.keyboard.press('Control+Backquote'); // leave the terminal so the app combo fires
    await page
      .waitForFunction(
        () => !document.activeElement?.classList.contains('xterm-helper-textarea'),
        null,
        { timeout: 3000 },
      )
      .catch(() => {});
    await page.keyboard.press('Control+Shift+P');
    const palette = await page
      .locator('.palette')
      .first()
      .waitFor({ state: 'visible', timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    if (!palette) continue;
    await page.keyboard.type('architecture');
    await page.keyboard.press('Enter');
    opened = await page
      .locator('.archnode')
      .first()
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) await page.keyboard.press('Escape').catch(() => {});
  }
  assert(opened, 'architecture canvas should open (via the command palette)');
  await page.waitForFunction(() => !!window.__archDoc, null, { timeout: 5000 });
  log('canvas open ✓');

  const gid = await page.evaluate(() => window.__archGraphId);
  const nodeIds = await page.evaluate(
    (g) => window.__archDoc.graphs[g].nodes.map((n) => n.id),
    gid,
  );
  const [a, b] = nodeIds;

  // Auto-layout (issue #3): Tidy arranges the graph left-to-right by dataflow. The seed wires
  // n-ui → n-core, so after tidy the source node sits strictly left of its target.
  await page.locator('.arch__tidy').click();
  await page.waitForFunction(
    ([g, aid, bid]) => {
      const ns = window.__archDoc.graphs[g].nodes;
      const na = ns.find((x) => x.id === aid);
      const nb = ns.find((x) => x.id === bid);
      return na && nb && na.x < nb.x;
    },
    [gid, a, b],
    { timeout: 5000 },
  );
  log('auto-layout (Tidy) ✓');

  // Inline title edit (slice A): double-click the title, rename, Enter persists to the doc.
  await page.locator(`.react-flow__node[data-id="${a}"] .archnode__title`).dblclick();
  await page.keyboard.type('Renamed Core');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    ([g, id]) => window.__archDoc.graphs[g].nodes.find((n) => n.id === id).title === 'Renamed Core',
    [gid, a],
    { timeout: 5000 },
  );
  log('inline title edit ✓');

  const outCount = () =>
    page.evaluate(
      ([g, id]) => (window.__archDoc.graphs[g].nodes.find((n) => n.id === id).outputs || []).length,
      [gid, a],
    );

  // Add an output port to node A. Select it (click the head, not a widget) so the ZUI reveals
  // its +/- widgets (spec A), then click "+ out".
  await page.locator(`.react-flow__node[data-id="${a}"] .archnode__head`).click();
  const addOut = page.locator(
    `.react-flow__node[data-id="${a}"] .archnode__col--out .archport__add`,
  );
  await addOut.waitFor({ state: 'visible', timeout: 5000 });
  await addOut.click();
  await page.waitForFunction(
    ([g, id]) =>
      (window.__archDoc.graphs[g].nodes.find((n) => n.id === id).outputs || []).length === 1,
    [gid, a],
    { timeout: 5000 },
  );
  log('add output port ✓');

  // Undo removes it; redo restores it.
  await page.keyboard.press('Control+z');
  await page.waitForFunction(
    ([g, id]) =>
      (window.__archDoc.graphs[g].nodes.find((n) => n.id === id).outputs || []).length === 0,
    [gid, a],
    { timeout: 5000 },
  );
  log('undo ✓');
  await page.keyboard.press('Control+Shift+z');
  await page.waitForFunction(
    ([g, id]) =>
      (window.__archDoc.graphs[g].nodes.find((n) => n.id === id).outputs || []).length === 1,
    [gid, a],
    { timeout: 5000 },
  );
  log('redo ✓');
  assert((await outCount()) === 1, 'node A should have one output after redo');

  // Rename the port in place.
  await page
    .locator(`.react-flow__node[data-id="${a}"] .archnode__col--out .archport__name`)
    .first()
    .dblclick();
  await page.keyboard.type('result');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    ([g, id]) =>
      window.__archDoc.graphs[g].nodes.find((n) => n.id === id).outputs[0].name === 'result',
    [gid, a],
    { timeout: 5000 },
  );
  log('rename port ✓');

  // Icon picker (slice A): re-select the node (undo/redo can clear selection), then pick an icon.
  await page.locator(`.react-flow__node[data-id="${a}"] .archnode__head`).click();
  await page.locator('.arch__iconpicker .arch__iconopt[aria-label="Database"]').click();
  await page.waitForFunction(
    ([g, id]) => window.__archDoc.graphs[g].nodes.find((n) => n.id === id).icon === 'database',
    [gid, a],
    { timeout: 5000 },
  );
  log('icon picker ✓');

  // Add an input to node B (select via its head to reveal widgets), then drag-wire A.out → B.in.
  await page.locator(`.react-flow__node[data-id="${b}"] .archnode__head`).click();
  const addIn = page.locator(`.react-flow__node[data-id="${b}"] .archnode__col--in .archport__add`);
  await addIn.waitFor({ state: 'visible', timeout: 5000 });
  await addIn.click();
  await page.waitForFunction(
    ([g, id]) =>
      (window.__archDoc.graphs[g].nodes.find((n) => n.id === id).inputs || []).length === 1,
    [gid, b],
    { timeout: 5000 },
  );
  const src = await page
    .locator(`.react-flow__node[data-id="${a}"] .archnode__col--out .react-flow__handle`)
    .first()
    .boundingBox();
  const tgt = await page
    .locator(`.react-flow__node[data-id="${b}"] .archnode__col--in .react-flow__handle`)
    .first()
    .boundingBox();
  assert(!!src && !!tgt, 'both port handles should be present');
  await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
  await page.mouse.down();
  await page.mouse.move(tgt.x + tgt.width / 2, tgt.y + tgt.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(
    (g) => window.__archDoc.graphs[g].edges.some((e) => e.sourcePort && e.targetPort),
    gid,
    { timeout: 5000 },
  );
  log('wire A.out → B.in ✓');

  // Regression (#2): the TYPED edge must not disappear when its node moves. Selecting/moving B
  // triggers the ZUI reveal that shifts its in-flow port handles; without updateNodeInternals React
  // Flow routes to stale positions and drops the edge. Target the typed edge specifically.
  const typedEdgeId = await page.evaluate(
    (g) => window.__archDoc.graphs[g].edges.find((e) => e.sourcePort && e.targetPort)?.id,
    gid,
  );
  const typedEdge = page.locator(`.react-flow__edge[data-id="${typedEdgeId}"]`);
  await typedEdge.waitFor({ state: 'attached', timeout: 5000 });
  const bBox = await page
    .locator(`.react-flow__node[data-id="${b}"] .archnode__head`)
    .boundingBox();
  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bBox.x + 120, bBox.y + 60, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(
    ([sel, x, y]) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return !!r && (Math.abs(r.x - x) > 20 || Math.abs(r.y - y) > 20);
    },
    [`.react-flow__node[data-id="${b}"] .archnode__head`, bBox.x, bBox.y],
    { timeout: 5000 },
  );
  assert(
    (await typedEdge.count()) === 1,
    'the typed edge should still render after moving the node (measured-size feedback preserves handle bounds)',
  );
  log('edge survives node move ✓');

  // Navigation (slice B): drill into A → breadcrumb grows + a read-only boundary node surfaces A's
  // declared output; Escape steps UP to the parent (does not close the canvas).
  await page.locator(`.react-flow__node[data-id="${a}"] .archnode__drill`).click();
  await page.waitForFunction((g) => window.__archGraphId !== g, gid, { timeout: 5000 });
  await page.locator('.archboundary--out').first().waitFor({ timeout: 5000 });
  const boundaryText = await page.locator('.archboundary--out').innerText();
  assert(/result/.test(boundaryText), 'boundary:out should surface the parent output "result"');
  assert((await page.locator('.arch__crumb').count()) === 2, 'breadcrumb should show two levels');
  log('drill + boundary interface ✓');

  await page.keyboard.press('Escape');
  await page.waitForFunction((g) => window.__archGraphId === g, gid, { timeout: 5000 });
  assert(
    (await page.locator('.archnode').count()) > 0,
    'Escape should step up to the parent (canvas still open), not close it',
  );
  log('Escape steps up ✓');

  // Interface authoring (slice E): open the Interfaces panel, create + name an interface, add a
  // field, then assign that interface as node A's output-port type through the shared picker.
  await page.locator('.arch__ifacesbtn').click();
  await page.locator('.ifaces__new').click();
  await page.waitForFunction(
    () => Object.keys(window.__archDoc.interfaces || {}).length === 1,
    null,
    { timeout: 5000 },
  );
  const ifaceId = await page.evaluate(() => Object.keys(window.__archDoc.interfaces)[0]);
  await page.locator('.ifacedetail__name').click();
  await page.keyboard.type('User');
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => window.__archDoc.interfaces[id]?.name === 'User', ifaceId, {
    timeout: 5000,
  });
  await page.locator('.ifacedetail__addfield').click();
  await page.waitForFunction(
    (id) => (window.__archDoc.interfaces[id]?.fields || []).length === 1,
    ifaceId,
    { timeout: 5000 },
  );
  log('define interface User + field ✓');

  // Close the panel (it takes precedence over the Inspector), select node A, and type its port.
  await page.locator('.arch__panelclose').click();
  await page.locator(`.react-flow__node[data-id="${a}"] .archnode__head`).click();
  const portChip = page.locator('.arch__portlist .arch__portrow .typechip').first();
  await portChip.waitFor({ state: 'visible', timeout: 5000 });
  await portChip.click();
  await page.locator('.typepicker__list button', { hasText: 'User' }).first().click();
  await page.waitForFunction(
    ([g, id, iid]) => {
      const n = window.__archDoc.graphs[g].nodes.find((x) => x.id === id);
      const t = (n?.outputs || [])[0]?.type;
      return t && t.kind === 'ref' && t.interfaceId === iid;
    },
    [gid, a, ifaceId],
    { timeout: 5000 },
  );
  log('assign interface type to port ✓');

  // Context menus (slice C): a ref-typed port's menu leads with "Edit interface…" and ends in a
  // danger "Remove port"; the component body menu offers Add-port items and ends in a danger
  // "Delete component". (Node A stays selected, so its ports are ZUI-revealed and right-clickable.)
  await page
    .locator(`.react-flow__node[data-id="${a}"] .archnode__col--out .archport`)
    .first()
    .click({ button: 'right' });
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  assert(
    /Edit interface/.test(await page.locator('.ctxmenu__item').first().innerText()),
    'ref-typed port menu should lead with Edit interface…',
  );
  assert(
    /Remove port/.test(await page.locator('.ctxmenu__item--danger').last().innerText()),
    'port menu last danger item should be Remove port',
  );
  await page.keyboard.press('Escape');
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached', timeout: 5000 });

  await page
    .locator(`.react-flow__node[data-id="${a}"] .archnode__head`)
    .click({ button: 'right' });
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  const bodyItems = await page.locator('.ctxmenu__item').allInnerTexts();
  assert(
    bodyItems.some((t) => /Add input port/.test(t)),
    'body menu should offer Add input port',
  );
  assert(
    /Delete component/.test(bodyItems[bodyItems.length - 1]),
    'body menu last item should be Delete component',
  );
  assert(
    /Delete component/.test(await page.locator('.ctxmenu__item--danger').last().innerText()),
    'Delete component should be the danger item',
  );
  await page.keyboard.press('Escape');
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached', timeout: 5000 });
  log('context menus (port + body) ✓');

  // Keyboard invocation (spec C §10): focus node A, Shift+F10 opens its menu with the first item
  // pre-highlighted; Escape closes and returns focus to the node.
  await page.locator(`.react-flow__node[data-id="${a}"]`).focus();
  await page.keyboard.press('Shift+F10');
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  assert(
    (await page.locator('.ctxmenu__item--active').count()) === 1,
    'Shift+F10 should open the menu with the first item highlighted',
  );
  await page.keyboard.press('Escape');
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(
    (id) => !!document.activeElement?.closest(`.react-flow__node[data-id="${id}"]`),
    a,
    { timeout: 5000 },
  );
  log('keyboard menu (Shift+F10) + focus-return ✓');

  // Composition (slice D): encapsulate a selection into a nested component. (Multi-node inference
  // is unit-tested in arch-encapsulate.test.ts; here we prove the button → reducer wiring: after
  // encapsulating A, A is no longer at root but lives inside a new component's child graph.)
  await page.locator(`.react-flow__node[data-id="${a}"] .archnode__head`).click();
  await page.locator('.arch__group').click();
  await page.waitForFunction(
    ([g, aid]) => {
      const doc = window.__archDoc;
      const root = doc.graphs[g];
      if (root.nodes.some((n) => n.id === aid)) return false; // A must have left the root graph
      return root.nodes.some(
        (n) => n.childGraph && doc.graphs[n.childGraph]?.nodes.some((x) => x.id === aid),
      );
    },
    [gid, a],
    { timeout: 5000 },
  );
  log('encapsulate ✓');

  // Composition followup (slice D): explode the component back out via its context menu — A returns
  // to the root graph and the component is gone (inverse of encapsulate; round-trip proof).
  const compId = await page.evaluate(
    (g) => window.__archDoc.graphs[g].nodes.find((n) => n.childGraph)?.id,
    gid,
  );
  assert(!!compId, 'a complex component should exist at root after encapsulate');
  await page
    .locator(`.react-flow__node[data-id="${compId}"] .archnode__head`)
    .click({ button: 'right' });
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.ctxmenu__item', { hasText: 'Explode component' }).click();
  await page.waitForFunction(
    ([g, aid, cid]) => {
      const root = window.__archDoc.graphs[g];
      return root.nodes.some((n) => n.id === aid) && !root.nodes.some((n) => n.id === cid);
    },
    [gid, a, compId],
    { timeout: 5000 },
  );
  log('explode round-trip ✓');

  // Named groups (slice D followup): Select all (via the pane menu, avoiding flaky shift-click) →
  // Group → a named box appears; Ungroup via its context menu keeps the member nodes.
  await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 40, y: 40 } });
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.ctxmenu__item', { hasText: 'Select all' }).click();
  const groupBtn = page.locator('.arch__makegroup');
  await groupBtn.waitFor({ state: 'visible', timeout: 5000 });
  await groupBtn.click();
  await page.waitForFunction((g) => (window.__archDoc.graphs[g].groups || []).length === 1, gid, {
    timeout: 5000,
  });
  assert(
    (await page.evaluate((g) => window.__archDoc.graphs[g].groups[0].memberIds.length, gid)) >= 2,
    'the group should contain the selected components',
  );
  await page.locator('.archgroup').first().waitFor({ timeout: 5000 });
  log('make group ✓');

  await page.locator('.archgroup__label').first().click({ button: 'right' });
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.ctxmenu__item', { hasText: 'Ungroup' }).click();
  await page.waitForFunction((g) => !window.__archDoc.graphs[g].groups, gid, { timeout: 5000 });
  assert(
    (await page.evaluate((g) => window.__archDoc.graphs[g].nodes.length, gid)) >= 2,
    'ungroup should keep the member nodes',
  );
  log('ungroup ✓');

  // Insert-space (slice D followup): hold Alt to reveal the capture overlay, then press-drag right on
  // the empty canvas to open horizontal room — the far-side nodes shift right (one undo step).
  const sumXBefore = await page.evaluate(
    (g) => window.__archDoc.graphs[g].nodes.reduce((s, n) => s + n.x, 0),
    gid,
  );
  await page.keyboard.down('Alt');
  const overlay = page.locator('.arch__spaceoverlay').first();
  await overlay.waitFor({
    state: 'visible',
    timeout: 5000,
  });
  const ob = await overlay.boundingBox();
  await page.mouse.move(ob.x + 60, ob.y + ob.height / 2);
  await page.mouse.down();
  await page.mouse.move(ob.x + 260, ob.y + ob.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await page.waitForFunction(
    ([g, before]) => window.__archDoc.graphs[g].nodes.reduce((s, n) => s + n.x, 0) > before + 1,
    [gid, sumXBefore],
    { timeout: 5000 },
  );
  log('insert-space ✓');

  // Editable proposal review (issue #1): an agent writes .conduit/architecture.proposed.json; the
  // banner offers "Review changes"; Review loads the proposal onto the canvas as an editable draft;
  // Apply saves it as canonical and clears the proposal. Drives the REAL host proposal watcher.
  const base = await page.evaluate(() => window.__archDoc);
  base.graphs[base.rootGraph].nodes.push({
    id: 'n-proposed',
    title: 'PROPOSED_NODE',
    kind: 'service',
    x: 480,
    y: 480,
  });
  const proposalPath = join(tmpProject, '.conduit', 'architecture.proposed.json');
  writeFileSync(
    proposalPath,
    JSON.stringify({ conduit: 1, kind: 'architecture', updatedAt: Date.now(), data: base }),
  );
  // Banner appears (via the armed host watcher); its primary action reads "Review changes".
  await page.locator('.proposal').first().waitFor({ timeout: 8000 });
  assert(
    /Review changes/.test(await page.locator('.proposal__accept').innerText()),
    'the arch proposal banner should offer "Review changes", not blind Accept',
  );
  await page.locator('.proposal__accept').click();
  // Review mode: the review bar shows and the proposed node is on the canvas (editable draft).
  await page.locator('.arch__reviewbar').first().waitFor({ timeout: 5000 });
  await page.waitForFunction(
    () => {
      const g = window.__archDoc.graphs[window.__archGraphId];
      return g?.nodes.some((x) => x.id === 'n-proposed');
    },
    null,
    { timeout: 5000 },
  );
  await page
    .locator('.react-flow__node[data-id="n-proposed"] .archnode--added')
    .first()
    .waitFor({ state: 'attached', timeout: 5000 });
  log('proposal → review ✓');

  // Apply: the reviewed doc becomes canonical and the proposal file is deleted.
  await page.locator('.arch__reviewapply').click();
  await page.locator('.arch__reviewbar').first().waitFor({ state: 'detached', timeout: 5000 });
  const cleared = await waitGone(proposalPath, join(tmpProject, '.conduit'), 3000);
  assert(cleared, 'Apply should delete the consumed .proposed.json');
  const canonical = JSON.parse(
    readFileSync(join(tmpProject, '.conduit', 'architecture.json'), 'utf8'),
  );
  const canonicalNodes = Object.values(canonical.data.graphs).flatMap((g) =>
    g.nodes.map((x) => x.id),
  );
  assert(
    canonicalNodes.includes('n-proposed'),
    'Apply should save the reviewed doc (incl. the proposed node) as canonical',
  );
  log('proposal → apply persists canonical ✓');

  log('all assertions passed ✓');
  await closeApp(app, page);
} catch (err) {
  console.error('[arch-node-graph] FAIL', err);
  if (launched) {
    await launched.page.screenshot({ path: join(tmpdir(), 'arch-fail.png') }).catch(() => {});
    await closeApp(launched.app, launched.page).catch(() => {});
  }
  await finishScenario(1);
}
