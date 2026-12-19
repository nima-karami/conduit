import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessionStartCommand } from '../../src/claude-hook-settings';
import { backupOnce, writeConfigAtomic } from '../../src/conduit-mcp/config-file-io';
import { BACKUP_SUFFIX, ConfigFormatError } from '../../src/conduit-mcp/install-types';
import {
  deletePath,
  getPath,
  parseJsonConfig,
  serializeJsonConfig,
  setPath,
} from '../../src/conduit-mcp/json-config';
import type { SetupItemStatus } from '../../src/conduit-mcp/setup-types';
import { agentRuntimePaths } from './hook-client-file';

export function setupError(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'EIO';
}

function optional<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (setupError(error) === 'ENOENT') return null;
    throw error;
  }
}

export function fingerprint(file: string) {
  if (!optional(() => fs.lstatSync(file))) return null;
  const realPath = fs.realpathSync(file);
  const stat = fs.statSync(realPath, { bigint: true });
  if (!stat.isFile()) throw new ConfigFormatError('EUNEDITABLE', 'Not a regular file');
  const raw = fs.readFileSync(realPath);
  return {
    realPath,
    mtime: stat.mtimeNs,
    inode: stat.ino,
    mode: Number(stat.mode & 0o7777n),
    raw,
    text: raw.toString('utf8'),
  };
}

export function assertFingerprint(file: string, before: ReturnType<typeof fingerprint>) {
  let after: ReturnType<typeof fingerprint>;
  try {
    after = fingerprint(file);
  } catch (error) {
    throw Object.assign(new Error('The file changed since review', { cause: error }), {
      code: 'ECHANGED',
    });
  }
  if (
    before?.realPath !== after?.realPath ||
    before?.mode !== after?.mode ||
    before?.mtime !== after?.mtime ||
    before?.inode !== after?.inode ||
    !(before?.raw.equals(after?.raw ?? Buffer.alloc(0)) ?? !after)
  ) {
    throw Object.assign(new Error('The file changed since review'), { code: 'ECHANGED' });
  }
}

export interface SetupOrigin {
  fileCreated: boolean;
  hookContainerCreated?: boolean;
}

export interface SetupSnapshot {
  status: SetupItemStatus;
  before?: ReturnType<typeof fingerprint>;
  backupPath?: string;
  verify?(): void;
  write?(remove: boolean, origin?: SetupOrigin): string[];
  hookContainerCreated?: boolean;
  commandChanges?: boolean;
}

function snapshot(file: string | undefined, read: (file: string) => SetupSnapshot): SetupSnapshot {
  if (file === undefined) return { status: { state: 'unsupported', path: '' } };
  try {
    return read(file);
  } catch (error) {
    return { status: { state: 'unreadable', path: file, errorCode: setupError(error) } };
  }
}

const skillBody = `---
name: conduit
description: Message peers or the owner, open and wait for helpers, read screens, and ask the owner for input.
---

Read the Conduit operating guide through \`mcp__conduit__read_guide\` before using Conduit.
If Conduit tools or the guide are unavailable, stop and let the owner know.
`;
const mark = /^conduit-setup: (.+)\n/m;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const format = 1;

function replaceMark(text: string, value: string) {
  return text.replace(mark, () => value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readSkill(file: string | undefined, owner: string): SetupSnapshot {
  return snapshot(file, (file) => {
    const folder = path.dirname(file);
    const directory = optional(() => fs.lstatSync(folder, { bigint: true }));
    if (directory && !directory.isDirectory()) {
      throw new ConfigFormatError('EUNEDITABLE', 'Skill path is not a directory');
    }
    const before = fingerprint(file);
    const text = before?.text ?? '';
    const status: SetupItemStatus = { path: file, state: directory ? 'foreign' : 'missing' };
    const marked = text.match(mark)?.[1];
    if (marked) {
      let metadata: unknown;
      try {
        metadata = JSON.parse(marked);
      } catch {
        metadata = null;
      }
      if (
        record(metadata) &&
        typeof metadata.owner === 'string' &&
        typeof metadata.format === 'number'
      ) {
        if (path.relative(owner, metadata.owner) !== '') {
          status.state = 'other-conduit';
          status.owner = metadata.owner;
        } else if (metadata.hash !== digest(replaceMark(text, ''))) {
          status.state = 'edited';
        } else {
          status.state =
            metadata.format === format && replaceMark(text, '') === skillBody
              ? 'current'
              : 'outdated';
        }
      }
    }
    const backups = path.join(path.dirname(path.dirname(folder)), 'conduit-setup-backups');
    const folderBackup = path.join(backups, 'conduit');
    const fileBackup = path.join(
      backups,
      status.state === 'edited' ? `${digest(text).slice(0, 16)}-SKILL.md` : 'SKILL.md',
    );
    const replaceFolder = status.state === 'foreign';
    const verify = () => {
      assertFingerprint(file, before);
      const now = optional(() => fs.lstatSync(folder, { bigint: true }));
      if (directory?.ino !== now?.ino || (replaceFolder && directory?.mtimeNs !== now?.mtimeNs)) {
        throw Object.assign(new Error('The directory changed since review'), { code: 'ECHANGED' });
      }
    };
    return {
      status,
      before,
      backupPath: replaceFolder ? folderBackup : before ? fileBackup : undefined,
      verify,
      write(remove) {
        verify();
        if (remove) {
          if (before) backupOnce(fs, fileBackup, before.raw);
          verify();
          fs.unlinkSync(file);
          if (fs.readdirSync(folder).length) return [folder];
          fs.rmdirSync(folder);
          return [];
        }
        const metadata = JSON.stringify({ owner, format, hash: digest(skillBody) });
        const contents = skillBody.replace('---\n', `---\nconduit-setup: ${metadata}\n`);
        if (replaceFolder) {
          if (fs.existsSync(folderBackup)) {
            throw new ConfigFormatError('EUNEDITABLE', 'Skill backup already exists');
          }
          fs.mkdirSync(backups, { recursive: true });
          verify();
          fs.renameSync(folder, folderBackup);
        } else {
          if (before) backupOnce(fs, fileBackup, before.raw);
          verify();
        }
        try {
          writeConfigAtomic(
            fs,
            replaceFolder ? file : (before?.realPath ?? file),
            contents,
            before?.mode,
          );
        } catch (error) {
          if (replaceFolder) {
            if (fs.existsSync(folder)) fs.rmdirSync(folder);
            fs.renameSync(folderBackup, folder);
          }
          throw error;
        }
        return replaceFolder ? [folderBackup] : [];
      },
    };
  });
}

const hookKeys = ['hooks', 'SessionStart'];
const ownerSuffix = '/runtime/agent-setup/conduit-hook-launcher.sh';

function hookOwner(entry: unknown, cli: 'claude' | 'codex') {
  if (!record(entry) || entry.type !== 'command' || typeof entry.command !== 'string') return null;
  const guarded = /^if \[ -f '(.+)' \]; then /.exec(entry.command);
  const direct = /^\/bin\/sh '(.+)' session-context (?:claude|codex)(?: global)?$/.exec(
    entry.command,
  );
  const quoted = guarded?.[1] ?? direct?.[1];
  if (!quoted) return null;
  const launcher = quoted.replaceAll("'\\''", "'");
  if (!path.isAbsolute(launcher) || !launcher.endsWith(ownerSuffix)) return null;
  if (guarded && entry.command !== sessionStartCommand(launcher, cli)) return null;
  if (direct && !entry.command.endsWith(` ${cli}`) && !entry.command.endsWith(` ${cli} global`))
    return null;
  return launcher.slice(0, -ownerSuffix.length);
}

export function readHook(
  file: string | undefined,
  cli: 'claude' | 'codex',
  owner: string,
): SetupSnapshot {
  return snapshot(file, (file) => {
    const before = fingerprint(file);
    const root = parseJsonConfig(before?.text ?? '');
    const hooks = getPath(root, hookKeys) ?? [];
    if (!Array.isArray(hooks)) throw new ConfigFormatError('EJSON', 'SessionStart is not an array');
    const command = sessionStartCommand(agentRuntimePaths(owner).launcher, cli);
    const expected = { type: 'command', command, timeout: 5 };
    const status: SetupItemStatus = { path: file, state: 'missing' };
    const ours = hooks.flatMap((group: unknown) =>
      record(group) && Array.isArray(group.hooks)
        ? group.hooks.flatMap((entry: unknown) => {
            const owner = hookOwner(entry, cli);
            return owner === null ? [] : [{ owner, entry, group }];
          })
        : [],
    );
    const own = ours.filter((hook) => path.relative(owner, hook.owner) === '');
    const other = ours.find((hook) => path.relative(owner, hook.owner) !== '');
    if (other) {
      status.state = 'other-conduit';
      status.owner = other.owner;
    } else if (own.length > 0) {
      const edited = own.some(
        ({ entry, group }) =>
          record(entry) &&
          (Object.keys(entry).some((key) => !Object.hasOwn(expected, key)) ||
            (entry.timeout !== undefined && entry.timeout !== expected.timeout) ||
            group.matcher !== undefined),
      );
      const outdated =
        own.length !== 1 ||
        own.some(
          ({ entry }) =>
            record(entry) && (entry.timeout === undefined || entry.command !== command),
        );
      status.state = edited ? 'edited' : outdated ? 'outdated' : 'current';
    }
    // Validate the parent even if SessionStart itself is absent.
    setPath(root, hookKeys, hooks);
    const verify = () => assertFingerprint(file, before);
    return {
      status,
      before,
      backupPath: before ? file + BACKUP_SUFFIX : undefined,
      verify,
      commandChanges: own.some(({ entry }) => record(entry) && entry.command !== command),
      hookContainerCreated: !Object.hasOwn(root, 'hooks'),
      write(remove, origin) {
        verify();
        let updated = false;
        const next = hooks.flatMap((group: unknown) => {
          if (!record(group) || !Array.isArray(group.hooks)) return [group];
          let touched = false;
          const kept = group.hooks.flatMap((entry: unknown) => {
            const installedBy = hookOwner(entry, cli);
            if (
              installedBy === null ||
              (path.relative(owner, installedBy) !== '' && installedBy !== status.owner)
            ) {
              return [entry];
            }
            touched = true;
            if (remove || updated || group.matcher !== undefined) return [];
            updated = true;
            return [expected];
          });
          if (!touched) return [group];
          return kept.length ||
            Object.keys(group).some((key) => key !== 'hooks' && key !== 'matcher')
            ? [{ ...group, hooks: kept }]
            : [];
        });
        if (!updated && !remove) next.push({ hooks: [expected] });
        let output = next.length ? setPath(root, hookKeys, next) : deletePath(root, hookKeys);
        const remaining = output.hooks;
        if (
          (origin?.fileCreated || origin?.hookContainerCreated) &&
          record(remaining) &&
          Object.keys(remaining).length === 0
        )
          output = deletePath(output, ['hooks']);
        if (before) backupOnce(fs, file + BACKUP_SUFFIX, before.raw);
        verify();
        // Only a link at the file itself is the user's to keep; a linked parent (a linked home) is not.
        if (
          remove &&
          origin?.fileCreated &&
          Object.keys(output).length === 0 &&
          !fs.lstatSync(file).isSymbolicLink()
        ) {
          fs.unlinkSync(file);
        } else {
          const bom = before?.text.startsWith('\ufeff') ? '\ufeff' : '';
          writeConfigAtomic(
            fs,
            before?.realPath ?? file,
            bom + serializeJsonConfig(output),
            before?.mode,
          );
        }
        return [];
      },
    };
  });
}
