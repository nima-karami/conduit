import { evaluateMain, patchMain } from '../main-process-patch.mjs';

/**
 * Says where a Desktop window is stuck when it stops answering, which a timed-out click can't:
 * a late main loop, a window that doesn't answer, what each process burns, and the script it is in.
 * Lines go to stdout as they happen, so they survive the watchdog.
 */
export async function watchForStall(app) {
  const out = app.process().stdout;
  const print = (chunk) => {
    for (const line of String(chunk).split('\n')) if (line.startsWith('[stall]')) console.log(line);
  };
  out?.on('data', print);
  await patchMain(app, ({ app: electron, BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const say = (kind, data) => process.stdout.write(`[stall] ${kind} ${JSON.stringify(data)}\n`);
    // Attached before anything hangs: a window that is stuck in script can't take it up later.
    contents.debugger.attach();
    contents.debugger.on('message', (_event, method, params) => {
      if (method !== 'Debugger.paused') return;
      say(
        'script',
        params.callFrames
          .slice(0, 12)
          .map((frame) => `${frame.functionName}@${frame.location.lineNumber}`),
      );
      void contents.debugger.sendCommand('Debugger.resume');
    });
    void contents.debugger.sendCommand('Debugger.enable');
    let last = Date.now();
    let asked = 0;
    let paused = false;
    const timer = setInterval(() => {
      const now = Date.now();
      const mainLateMs = now - last - 1000;
      last = now;
      const waitMs = asked === 0 ? 0 : now - asked;
      if (asked === 0) {
        asked = now;
        void contents.executeJavaScript('1').then(() => {
          asked = 0;
        });
      }
      if (mainLateMs < 1000 && waitMs < 3000) return;
      say('late', {
        mainLateMs,
        windowSilentMs: waitMs,
        cpu: electron.getAppMetrics().map((one) => [one.type, Math.round(one.cpu.percentCPUUsage)]),
      });
      if (waitMs < 5000 || paused) return;
      paused = true;
      void contents.debugger.sendCommand('Debugger.pause');
    }, 1000);
    globalThis.stopStallProbe = () => {
      clearInterval(timer);
      contents.debugger.detach();
    };
  });
  return async () => {
    await evaluateMain(app, () => globalThis.stopStallProbe());
    out?.off('data', print);
  };
}
