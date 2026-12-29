import path from 'node:path';
import { TREE_FIRST_MAX } from '@conduit/workspace/contracts/read-tree';
import { z } from 'zod';
import type { FileCalls } from './window-files';

const text = z.string().min(1);
const hasNoPath = (name: string) =>
  name === path.basename(name) && name !== '.' && name !== '..' && !name.includes('\0');
/** On Windows a colon names a hidden stream of another file. */
const fileName = text.refine(
  (name) => hasNoPath(name) && !(path.sep === '\\' && name.includes(':')),
);
const at = {
  id: text,
  folder: text,
  name: fileName,
  onConflict: z.enum(['refuse', 'rename', 'overwrite']),
};
const relative = z.array(fileName).max(256);
const dnd = z.strictObject({ onConflict: z.enum(['error', 'replace', 'rename']).optional() });
/** Below the folder the same request names. The access check resolves them against it. */
const below = z.string().refine((rel) => !path.isAbsolute(rel) && !rel.split('/').includes('..'));
const lines = z.tuple([z.number(), z.number()]);

/**
 * The one reading of each file call. Access is asked about these fields and the handler runs on these fields, so a
 * request can't show one path to the check and another to the disk. That is why nothing unknown gets through.
 */
export const fileArguments = {
  writeFile: z.tuple([
    text,
    z.string(),
    z.strictObject({ expected: z.string().nullable().optional() }).optional(),
  ]),
  fsMutate: z.tuple([
    z.discriminatedUnion('op', [
      z.strictObject({
        op: z.enum(['createFile', 'createDir', 'remove', 'removePermanent']),
        path: text,
      }),
      z.strictObject({ op: z.literal('rename'), from: text, to: text }),
    ]),
  ]),
  fsMove: z.tuple([text, text, dnd.optional()]),
  fsCopy: z.tuple([text, text, dnd.optional()]),
  readFileChunk: z.tuple([
    z.strictObject({
      path: text,
      offset: z.int().nonnegative(),
      version: z.string().min(1).max(256).optional(),
    }),
  ]),
  readTree: z.tuple([
    z.union([
      z.strictObject({
        path: text,
        maxBytes: z.int().positive(),
        first: z.array(below).max(TREE_FIRST_MAX).optional(),
        only: z.literal(true).optional(),
      }),
      z.strictObject({ path: text, walk: text }),
    ]),
  ]),
  upload: z.tuple([
    z.union([
      z.strictObject({ ...at, base64: z.string(), last: z.boolean() }),
      z.strictObject({
        ...at,
        entry: z.literal('begin'),
        directory: z.boolean(),
        bytes: z.int().nonnegative(),
      }),
      z.strictObject({
        ...at,
        entry: z.literal('append'),
        relative,
        base64: z.string(),
        last: z.boolean(),
      }),
      z.strictObject({ ...at, entry: z.literal('directory'), relative }),
      z.strictObject({ ...at, entry: z.literal('commit') }),
      z.strictObject({ ...at, entry: z.literal('cancel') }),
    ]),
  ]),
} satisfies { [C in keyof FileCalls]: z.ZodType<Parameters<FileCalls[C]>> };

export const gitArguments = z.tuple([
  z.discriminatedUnion('op', [
    z.strictObject({
      root: text,
      op: z.enum(['stageFile', 'unstageFile', 'discardTracked', 'discardUntracked']),
      path: text,
    }),
    z.strictObject({
      root: text,
      op: z.enum(['stageAll', 'unstageAll']),
      paths: z.array(text).optional(),
    }),
    z.strictObject({ root: text, op: z.enum(['stashPush', 'stashPop']) }),
    z.strictObject({
      root: text,
      op: z.enum(['stageHunk', 'unstageHunk', 'discardHunk']),
      path: text,
      range: z.strictObject({ new: lines, old: lines }),
      expect: z.strictObject({ head: z.string(), work: z.string() }).optional(),
    }),
  ]),
]);

export const fileMessages = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('readDir'),
    path: text,
    auto: z.boolean().optional(),
    asked: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal('readFile'),
    path: text,
    auto: z.boolean().optional(),
    requestId: z.number().optional(),
    parts: z.literal(true).optional(),
    asked: z.number().optional(),
  }),
  z.strictObject({ type: z.literal('md:image'), requestId: z.number(), path: text }),
  z.strictObject({ type: z.literal('watchFiles'), paths: z.array(text) }),
]);
