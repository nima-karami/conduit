import { execFile } from '@conduit/node-support/start-process';

const MAX_BYTES = 64 * 1024;

/**
 * What a program prints, whichever way it exits. Null when it can't start or runs past `limitMs`.
 * `args` are constants: on Windows they pass through cmd, which npm's shims need.
 */
export function programOutput(
  file: string,
  args: readonly string[],
  limitMs: number,
): Promise<string | null> {
  const shim = /\.(cmd|bat)$/i.test(file);
  return new Promise((resolve) => {
    const child = execFile(
      shim ? (process.env.ComSpec ?? 'cmd.exe') : file,
      shim ? ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`] : [...args],
      {
        timeout: limitMs,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_BYTES,
        windowsHide: true,
        windowsVerbatimArguments: shim,
      },
      (error, stdout, stderr) => {
        const exited = error === null || typeof error.code === 'number';
        resolve(exited ? `${stdout}\n${stderr}` : null);
      },
    );
    child.stdin?.on('error', () => {
      // It ended before its input was closed; the callback above says how.
    });
    child.stdin?.end();
  });
}
