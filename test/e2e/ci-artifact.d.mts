export type Gh = (args: string[], options?: { binary?: boolean }) => string | Buffer;

export interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  workflow_run: { id: number };
}

export const runGh: Gh;
export function actionsApi(repo: string, path: string, gh?: Gh): unknown;
export function unzipEntry(zip: Buffer, wanted: string): Buffer;
export function readArtifactJson(repo: string, artifactId: number, file: string, gh?: Gh): unknown;
export function artifactsNamed(repo: string, name: string, gh?: Gh): Artifact[];
export function requireTree(tree: string): void;
