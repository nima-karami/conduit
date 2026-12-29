import * as processes from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';

/*
 * Node reports a program that can't start in three ways. Usually as an 'error' event. With no file handles left it
 * does so too, but the child has no streams. And some reasons, such as too long a command line or too little memory,
 * are thrown at the caller. Here it is always the event, then 'close', on a child that has what a running one has, so
 * a caller that handles a missing program handles every failed start.
 */

function isPiped(stdio: processes.StdioOptions | undefined, index: number) {
  const kind = Array.isArray(stdio) ? stdio[index] : stdio;
  return kind === undefined || kind === null || kind === 'pipe' || kind === 'overlapped';
}

/** What it is sent goes nowhere, and what is read from it is at its end. */
function complete(child: processes.ChildProcess, stdio: processes.StdioOptions | undefined) {
  const output = (index: number) => (isPiped(stdio, index) ? Readable.from([]) : null);
  child.stdin = isPiped(stdio, 0) ? new Writable({ write: (_chunk, _as, done) => done() }) : null;
  child.stdout = output(1);
  child.stderr = output(2);
  child.send = (...args: unknown[]) => {
    const told = args.at(-1);
    if (typeof told === 'function') process.nextTick(told, new Error('The program did not start'));
    return false;
  };
  return child;
}

/** Until the 'error' event Node would signal process 0, which is everything in our own process group. */
function unkillable(child: processes.ChildProcess) {
  child.kill = () => false;
  return child;
}

function notStarted(error: unknown, stdio?: processes.StdioOptions) {
  const child = unkillable(complete(new processes.ChildProcess(), stdio));
  process.nextTick(() => {
    child.emit('error', error);
    child.emit('close', null, null);
  });
  return child;
}

function start(file: string, args: readonly string[], options: processes.SpawnOptions = {}) {
  let child: processes.ChildProcess;
  try {
    child = processes.spawn(file, args, options);
  } catch (error) {
    return notStarted(error, options.stdio);
  }
  if (child.pid !== undefined) return child;
  // Its 'error' and 'close' are on their way.
  return unkillable(child.stdin === undefined ? complete(child, options.stdio) : child);
}

function run(...args: unknown[]) {
  try {
    return Reflect.apply(processes.execFile, processes, args);
  } catch (error) {
    const done = args.at(-1);
    if (typeof done === 'function') process.nextTick(done, error, '', '');
    const child = notStarted(error);
    // The callback has it, as with any other error of execFile.
    child.on('error', () => undefined);
    return child;
  }
}

/** As in node:child_process, but a start that fails never throws. */
export const spawn = start as typeof processes.spawn;

/** As in node:child_process, but a start that fails never throws. */
export const execFile = Object.assign(run, {
  [promisify.custom]: async (...args: unknown[]) =>
    Reflect.apply(promisify(processes.execFile), undefined, args),
}) as unknown as typeof processes.execFile;
