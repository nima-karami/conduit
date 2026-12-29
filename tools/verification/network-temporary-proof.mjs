import assert from 'node:assert/strict';

export async function proveRevocation({
  browser,
  page,
  signIn,
  api,
  account,
  openTerminal,
  first,
  log,
  shot,
  provider,
}) {
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const echo = await first.call({ op: 'phone' });
    const mobile = await signIn(phone);
    await openTerminal(phone, echo.label);
    const screen = phone.locator('.xterm-rows:visible');
    await phone.getByRole('textbox', { name: 'Terminal message' }).fill('Q');
    await phone.getByRole('button', { name: 'Send', exact: true }).click();
    await screen.getByText('ECHO:Q').first().waitFor();
    await shot('mobile-control', phone);
    const device = (await mobile('account')).devices.find((d) => d.current);
    assert(device && !account.devices.some((d) => d.id === device.id));
    await api(`devices/${device.id}`, undefined, 'DELETE');
    await screen.waitFor({ state: 'hidden', timeout: 10000 });
    await phone.reload();
    const accountAfterReload = await phone.evaluate(async () =>
      (await fetch('/v2/account', { cache: 'no-store' })).json(),
    );
    assert.equal(accountAfterReload.error, 'signed_out');
    await phone.getByText('Sign in to Conduit', { exact: true }).waitFor();
    await shot('phone-signed-out', phone);
    assert.equal(await screen.count(), 0);
    log('Phone control ended on revocation and stayed closed after reload');
  } catch (error) {
    await shot('phone-failure', phone);
    throw error;
  } finally {
    await phone.close();
  }

  const viewer = await browser.newPage();
  const network = account.owned[0].id;
  const base = `networks/${network}`;
  const guest = (await api(`${base}/roles`)).find((r) => r.name === 'Guest');
  assert(guest);
  const on = { kind: 'machine', id: first.machine };
  const invitation = await api(`${base}/invites`, {
    role: guest.id,
    email: null,
    shares: [{ on, level: 'view', agentsToo: false }],
  });
  try {
    provider.addUser({
      id: 'viewer',
      email: 'viewer@example.test',
      name: 'Viewer',
      verified: true,
    });
    const view = await signIn(viewer);
    const person = await view('account');
    assert.notEqual(person.id, account.id);
    const token = new URL(invitation.url).pathname.split('/').at(-1);
    const joined = await view(`invites/${token}/answer`, { accept: true });
    assert.equal(joined.network, network);
    await viewer.reload();
    const entry = (await view('directory')).machines.find((m) => m.id === first.machine);
    assert.equal(entry?.access, 'view');
    // The passkey offer loads after the directory and moves the session rows.
    await viewer.locator('.passkey-offer').getByRole('button', { name: 'Dismiss' }).click();
    await viewer.waitForLoadState('networkidle');
    viewer.on('pageerror', (error) => console.error('Viewer error', error.message.slice(0, 150)));
    await openTerminal(viewer, first.ready.echoLabel, true);
    const screen = viewer.locator('.xterm-rows:visible');
    const owner = await openTerminal(page, first.ready.echoLabel);
    await page.keyboard.press('u');
    await screen.getByText('ECHO:u').first().waitFor();
    await viewer.keyboard.press('v');
    await page.keyboard.press('y');
    await screen.getByText('ECHO:y').first().waitFor();
    assert(!(await owner.innerText()).includes('ECHO:v'));
    await shot('view-only', viewer);
    const grant = (await api('grants')).find(
      (g) => g.to === person.id && g.on.id === first.machine,
    );
    assert.equal(grant?.level, 'view');
    await api(`grants/${grant.id}`, undefined, 'DELETE');
    await screen.waitFor({ state: 'hidden', timeout: 10000 });
    assert(
      !(await view('directory')).machines.some(
        (m) => m.id === first.machine && m.access === 'view',
      ),
    );
    log('View access ended on revocation');
  } catch (error) {
    await shot('viewer-failure', viewer);
    throw error;
  } finally {
    await viewer.close();
  }
}
