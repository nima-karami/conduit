import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Clipboard, NativeImage } from 'electron';
import {
  isTerminalImagePath,
  readTerminalImages,
  type TerminalImage,
  validateTerminalImages,
} from '../src/terminal-attachments';

type ReadClipboard = Pick<Clipboard, 'availableFormats' | 'readBuffer' | 'readText'> & {
  readImage(): Pick<NativeImage, 'isEmpty' | 'toPNG'>;
};
type PasteInput = { text: string } | { images: TerminalImage[] } | null;
type FileReaders = { windows(): Promise<string[]>; mac(): Promise<string[]> };

function fileUrls(raw: string): string[] {
  const paths: string[] = [];
  for (const line of raw.split(/[\r\n\0]+/)) {
    if (!line.startsWith('file://')) continue;
    try {
      paths.push(fileURLToPath(line));
    } catch {
      throw new Error('The clipboard contains an invalid file URL.');
    }
  }
  return paths;
}

async function nativePaths(command: string, args: string[]): Promise<string[]> {
  const { stdout } = await promisify(execFile)(command, args, {
    timeout: 2_000,
    windowsHide: true,
    maxBuffer: 128 * 1024,
  });
  if (!stdout.trim()) return [];
  const value: unknown = JSON.parse(stdout);
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === 'string' && isAbsolute(item),
  );
}

const nativeFiles: FileReaders = {
  windows: () =>
    nativePaths('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-Command',
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8; @(Get-Clipboard -Format FileDropList -ErrorAction Stop | ForEach-Object FullName) | ConvertTo-Json -Compress',
    ]),
  mac: () =>
    nativePaths('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      `
    ObjC.import('AppKit');
    const board = $.NSPasteboard.generalPasteboard;
    const urls = board.readObjectsForClassesOptions([$.NSURL], null);
    const files = [];
    for (let i = 0; i < urls.count; i++) {
      const url = urls.objectAtIndex(i);
      if (url.isFileURL) files.push(ObjC.unwrap(url.path));
    }
    JSON.stringify(files.length ? files :
      ObjC.deepUnwrap(board.propertyListForType('NSFilenamesPboardType')) || []);
  `,
    ]),
};

export async function readTerminalPaste(
  clipboard: ReadClipboard,
  platform: NodeJS.Platform,
  readers = nativeFiles,
): Promise<PasteInput> {
  const formats = clipboard.availableFormats();
  const text = clipboard.readText();
  const urls = formats.find((format) =>
    ['x-special/gnome-copied-files', 'text/uri-list', 'public.file-url'].includes(format),
  );
  const fileList =
    urls || formats.some((format) => /^(CF_HDROP|FileNameW?|NSFilenamesPboardType)$/i.test(format));
  if (fileList) {
    // Chromium can advertise URI-list for native filename formats without exposing the raw buffer.
    let paths: string[];
    try {
      paths =
        platform === 'win32'
          ? await readers.windows()
          : platform === 'darwin'
            ? await readers.mac()
            : urls
              ? fileUrls(clipboard.readBuffer(urls).toString())
              : [];
    } catch (error) {
      if (text) return { text };
      throw error;
    }
    if (paths.length && paths.every(isTerminalImagePath)) {
      return { images: await readTerminalImages(paths) };
    }
    // Finder also advertises the selected file's icon as an image.
    return text ? { text } : null;
  }
  if (text) return { text };
  const image = clipboard.readImage();
  if (image.isEmpty()) return null;
  const images: TerminalImage[] = [{ extension: '.png', bytes: image.toPNG() }];
  validateTerminalImages(images);
  return { images };
}
