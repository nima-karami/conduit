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
  /** A command shown after the message as code. */
  code?: string;
  variant: ToastVariant;
  action?: ToastAction;
  close?: ToastAction;
  removal?: Removal;
}

export interface PushToastInput {
  message: string;
  code?: string;
  variant: ToastVariant;
  /** Auto-dismiss delay in ms. Default ~5s. Pass 0 to disable the auto-dismiss timer. */
  durationMs?: number;
  action?: ToastAction;
  close?: ToastAction;
  /** The removed row it speaks of, which becomes it (../motion/moving-rows.ts). */
  removal?: Removal | undefined;
}

type Listener = () => void;

const DEFAULT_DURATION_MS = 5000;

let toasts: readonly Toast[] = [];
const listeners = new Set<Listener>();
let seq = 0;

function notify(next: readonly Toast[]): void {
  toasts = next;
  listeners.forEach((l) => {
    l();
  });
}

/** Push a toast; returns its id. Auto-dismisses after `durationMs` unless that is 0. */
export function pushToast(input: PushToastInput): string {
  const id = `t${++seq}`;
  notify([
    ...toasts,
    {
      id,
      message: input.message,
      ...(input.code ? { code: input.code } : {}),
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
}
