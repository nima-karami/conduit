import type { GitOp } from '@conduit/workspace/workbench/git-actions';
import { Minus, Plus, Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';

export const rowActionIcon = (op: GitOp): ReactNode => {
  const Icon = op === 'stageFile' ? Plus : op === 'unstageFile' ? Minus : Undo2;
  return <Icon size={14} aria-hidden />;
};
