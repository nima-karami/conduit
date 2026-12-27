import { createLogFile } from '../../packages/node-support/log-file';
import { recordCrashes } from '../../packages/node-support/record-crashes';

const [logPath, how, recording] = process.argv.slice(2);
if (recording !== 'none') {
  const log = createLogFile({
    path: logPath,
    source: { service: 'conduit-server', version: '1', instance: 'i' },
  });
  // As the app does: it lives through a rejection, so it has to listen for one.
  recordCrashes(log.write, { rejections: recording === 'rejections' });
}
const fail = () => {
  throw new RangeError('secret-text');
};
if (how === 'throw') setTimeout(fail, 0);
else if (how === 'unheard') for (const ms of [10, 20, 30]) setTimeout(() => console.error(ms), ms);
else void Promise.resolve().then(fail);
setTimeout(() => process.stdout.write('went on'), 200);
