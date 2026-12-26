export function nextReleaseVersion(current: string, bump: string): string;
export function releaseChangelog(changelog: string, version: string, date: string): string;
export function releaseReadme(readme: string, current: string, version: string): string;
export function describeNightlyStories(
  runs: { status: string; conclusion: string | null; head_sha: string; html_url: string }[],
): string;
