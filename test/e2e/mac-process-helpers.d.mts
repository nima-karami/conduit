// Only the surface unit tests import; the module is plain JS.
interface Row {
  pid: number;
  ppid: number;
  comm: string;
  cmdline: string;
}
export function parsePsTable(text: string): Row[];
export function readPsTable(o?: { run?: (...args: never[]) => unknown }): Row[];
export function killMacTree(
  rootPid: number,
  o?: {
    readTable?: () => { pid: number; ppid: number }[];
    kill?: (pid: number) => void;
    log?: (message: string) => void;
  },
): number[];
