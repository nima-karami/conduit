interface Job {
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string;
  steps?: { name: string; conclusion: string | null }[];
}
interface Row {
  name: string;
  status: string;
  seconds: number;
  attempts?: number;
}
interface Journal {
  shard: number;
  results: Row[];
}
interface Started {
  shard: number;
  clean: boolean;
}

export function journalFiles(
  names: readonly string[],
): { shard: number; attempt: number; file: string }[];
export function startedShards(jobs: readonly Job[], since?: string): Started[];
export function withLostJournals(
  plan: { shards: { index: number; names: string[] }[] },
  journals: readonly Journal[],
  started: readonly Started[],
): Journal[];
