import { config } from 'zod/mini';
import en from 'zod/v4/locales/en.js';

// Mini does not select a locale, but validation messages must match the full build.
if (!config().localeError) config(en());

export * from 'zod/mini';
