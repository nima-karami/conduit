// Only the surface unit tests import; the module is plain JS.
interface Row {
  pid: number;
  ppid: number;
  comm: string;
  cmdline: string;
}
export function parsePsTable(text: string): Row[];
export function readPsTable(o?: {
  run?: (...args: never[]) => unknown;
  environment?: boolean;
}): Row[];
export function killMacTree(
  rootPid: number,
  o?: {
    readTable?: () => { pid: number; ppid: number }[];
    kill?: (pid: number) => void;
    log?: (message: string) => void;
  },
): number[];
export function macLeftovers(
  userDataDir: string,
  names: { hcSession: string; hcSocket?: string },
  o?: { run?: (...args: never[]) => unknown; waitMs?: number; pollMs?: number },
): Promise<{ pid: number; program: string }[]>;
