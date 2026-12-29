/**
 * Toast store (K2 — save reliability). Subscribe/push store for transient, unmissable
 * notifications; the save path uses it to surface failures (out-of-root reject,
 * permission denied, file deleted) that an easy-to-miss in-editor banner hid before.
 *
 * Convention: silence = success. A successful save raises NO toast (the dirty dot
 * clearing is the signal); only failures toast.
 *
 * Same external-store shape as dirty-store.ts (useSyncExternalStore).
 */

import { capStatusText } from '@conduit/workspace/agent-status-text';
import type { Removal } from '../motion/surfaces';

export type ToastVariant = 'info' | 'error';

/** One optional affordance on a toast — Undo an auto-arm, Renew a missed fire (§2). One, not a
 *  row: a toast is a notification with a way out, not a dialog. */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: string;
  message: string;
  announcement?: string;
  /** A command shown after the message as code. */
  code?: string;
  variant: ToastVariant;
  action?: ToastAction;
  close?: ToastAction;
  removal?: Removal;
}

export interface PushToastInput {
  message: string;
  announcement?: string;
  code?: string;
  variant: ToastVariant;
  attention?: false;
  /** Auto-dismiss delay in ms. Default ~5s. Pass 0 to disable the auto-dismiss timer. */
  durationMs?: number;
  action?: ToastAction;
  close?: ToastAction;
  /** The removed row it speaks of, which becomes it (../motion/moving-rows.ts). */
  removal?: Removal | undefined;
}

type Listener = () => void;

const DEFAULT_DURATION_MS = 5000;
const ERROR_NEWS_LIMIT = 50;

let toasts: readonly Toast[] = [];
const listeners = new Set<Listener>();
let seq = 0;

interface ErrorNews {
  id: string;
  message: string;
  code?: string;
  at: number;
  read: boolean;
}

let errors: readonly ErrorNews[] = [];
let unreadErrors: readonly ErrorNews[] = [];
let readErrors: readonly ErrorNews[] = [];
const errorListeners = new Set<Listener>();
export const getErrorNews = () => unreadErrors;
export const getErrorHistory = () => readErrors;
export function subscribeErrorNews(listener: Listener) {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}
function publishErrors(next: readonly ErrorNews[]) {
  errors = next;
  unreadErrors = next.filter((error) => !error.read);
  readErrors = next.filter((error) => error.read);
  for (const listener of errorListeners) listener();
}
export function readErrorNews(ids: readonly string[]) {
  const read = new Set(unreadErrors.filter((error) => ids.includes(error.id)).map(({ id }) => id));
  if (read.size)
    publishErrors(errors.map((error) => (read.has(error.id) ? { ...error, read: true } : error)));
  return () => {
    if (read.size)
      publishErrors(
        errors.map((error) => (read.has(error.id) ? { ...error, read: false } : error)),
      );
  };
}

function notify(next: readonly Toast[]): void {
  toasts = next;
  listeners.forEach((l) => {
    l();
  });
}

/** Push a toast; returns its id. Auto-dismisses after `durationMs` unless that is 0. */
export function pushToast(input: PushToastInput): string {
  const id = `t${++seq}`;
  const cap = input.variant === 'error' ? capStatusText : (text: string) => text;
  const message = cap(input.message, 300);
  const code = input.code ? cap(input.code, 100) : undefined;
  if (input.variant === 'error' && input.attention !== false)
    publishErrors(
      [
        {
          id,
          message,
          ...(code ? { code } : {}),
          at: Date.now(),
          read: false,
        },
        ...errors.filter(
          (error) => error.message !== message || error.code !== (code || undefined),
        ),
      ].slice(0, ERROR_NEWS_LIMIT),
    );
  notify([
    ...toasts,
    {
      id,
      message,
      ...(input.announcement ? { announcement: cap(input.announcement, 300) } : {}),
      ...(code ? { code } : {}),
      variant: input.variant,
      ...(input.action ? { action: input.action } : {}),
      ...(input.close ? { close: input.close } : {}),
      ...(input.removal ? { removal: input.removal } : {}),
    },
  ]);
  const duration = input.durationMs ?? DEFAULT_DURATION_MS;
  if (duration > 0 && typeof setTimeout !== 'undefined') {
    setTimeout(() => dismissToast(id), duration);
  }
  return id;
}

/** Remove a toast by id. Unknown id is a harmless no-op. */
export function dismissToast(id: string): void {
  if (!toasts.some((t) => t.id === id)) return;
  notify(toasts.filter((t) => t.id !== id));
}

/** Stable snapshot reference until the list changes (for useSyncExternalStore). */
export function getToastsSnapshot(): readonly Toast[] {
  return toasts;
}

export function subscribeToasts(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Test-only: clear all toasts + listeners between cases. */
export function __resetToastsForTest(): void {
  toasts = [];
  listeners.clear();
  errors = [];
  unreadErrors = [];
  readErrors = [];
  errorListeners.clear();
}
