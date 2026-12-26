export const NETWORK_SCENES: Readonly<
  Record<
    string,
    | { pending: string }
    | { stories: readonly string[]; viewport: { width: number; height: number } }
  >
>;
