import { driveGuestLinks, guestLinksProfile } from './guest-links-ui-flow.mjs';
import { runScenario } from './harness.mjs';

await runScenario('guest-links-ui', driveGuestLinks, {
  userDataDir: guestLinksProfile(),
  openFolder: false,
});
