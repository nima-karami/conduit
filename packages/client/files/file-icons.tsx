import {
  Code2,
  File,
  FileCode2,
  FileImage,
  FileJson2,
  FileLock2,
  FileText,
  type LucideIcon,
  Palette,
  Settings2,
  SquareTerminal,
} from 'lucide-react';
import { type FileIconKind, fileIconColor, fileIconKind } from './file-icon';

const KIND_GLYPH: Record<FileIconKind, LucideIcon> = {
  code: FileCode2,
  json: FileJson2,
  markdown: FileText,
  style: Palette,
  web: Code2,
  image: FileImage,
  shell: SquareTerminal,
  config: Settings2,
  doc: FileText,
  lock: FileLock2,
  generic: File,
};

export function FileTypeIcon({
  name,
  size = 13,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const Glyph = KIND_GLYPH[fileIconKind(name)];
  return <Glyph size={size} className={className} color={fileIconColor(name)} />;
}
