// Match the messaging and Library pace while bounding runaway action and view loops.
export const ACT_RATE_PER_CALLER = 60;
export const ACT_RATE_GLOBAL = 120;
export const SHOW_RATE_PER_CALLER = 60;

// Starting a program also commits memory and other machine resources.
export const OPEN_RATE_PER_CALLER = 20;
export const OPEN_RATE_GLOBAL = 40;

// Keep the existing limits for another person's agents.
export const OTHER_ACT_RATE_PER_CALLER = 10;
export const OTHER_ACT_RATE_PER_MACHINE = 20;
export const OTHER_SHOW_RATE_PER_CALLER = 30;

// Cap all views from a remote machine because it supplies its own agent IDs.
export const SHOW_RATE_PER_MACHINE = 120;
