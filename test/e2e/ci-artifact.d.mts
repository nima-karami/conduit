export type Gh = (args: string[], options?: { binary?: boolean }) => string | Buffer;

export interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  workflow_run: { id: number };
}

export const runGh: Gh;
export function actionsApi(repo: string, path: string, gh?: Gh): unknown;
export function unzip(zip: Buffer): Map<string, Buffer>;
export function readArtifact(repo: string, artifactId: number, gh?: Gh): Map<string, Buffer>;
export function allPages(repo: string, path: string, key: string | null, gh?: Gh): unknown[];
export function readArtifactJson(repo: string, artifactId: number, file: string, gh?: Gh): unknown;
export function artifactsNamed(repo: string, name: string, gh?: Gh): Artifact[];
export function requireTree(tree: string): void;
