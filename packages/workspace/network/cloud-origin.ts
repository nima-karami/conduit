import { isCloudOrigin } from '@conduit/protocol/network/cloud-caller';
import bundled from '../../../build/cloud.json';

// Startup configuration is the trust boundary. Neither a pipe request nor a sign-in
// response can choose the server that will receive a device proof.
export function cloudOrigin(env: Readonly<Record<string, string | undefined>>): string | null {
  const origin = env.CONDUIT_CLOUD_ORIGIN ?? bundled.cloudOrigin;
  return typeof origin === 'string' && isCloudOrigin(origin) ? origin : null;
}
