import assert from 'node:assert/strict';
import { finishScenario, phase } from '../../harness.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount } from '../../helpers/web-account.mjs';

let code = 0;
try {
  await webAccount('passkey', async ({ page, login, account, passkey, origin }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    try {
      await login();
      phase('register a passkey with the virtual authenticator');
      const region = await account();
      await region.getByRole('button', { name: 'Passkey', exact: true }).click();
      const registered = region.getByRole('button', { name: /^Remove passkey / });
      await visibleBox(page, registered, 'Registered passkey');
      const name = await registered.getAttribute('aria-label');
      const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
      assert.equal(credentials.length, 1);
      assert.equal(credentials[0].rpId, new URL(origin).hostname);
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      const dialog = page.getByRole('alertdialog', { name: 'Sign out?' });
      const signedOut = page.waitForResponse(
        (r) => r.url() === `${origin}/v2/auth/sign-out` && r.ok(),
      );
      await dialog.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
      await signedOut;
      await page.waitForURL(`${origin}/`);
      await page.goto(`${origin}/sign-in`);
      phase('return to the same account using the passkey');
      await passkey.click();
      await page.waitForURL(`${origin}/`);
      await visibleBox(
        page,
        page.getByRole('navigation', { name: 'Dashboard' }),
        'Dashboard after passkey',
      );
      const again = await account();
      await visibleBox(page, again.getByRole('button', { name, exact: true }), 'Same passkey');
    } finally {
      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
      await cdp.detach();
    }
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
