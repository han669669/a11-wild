export type ToastTone = "success" | "error";

export interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly tone: ToastTone;
  readonly durationMs: number;
}

export interface ToastOptions {
  /** Reuse a stable key (e.g. "showcase-reorder") so rapid repeats update one toast in place. */
  id?: string;
  durationMs?: number;
}

const DEFAULT_DURATION: Record<ToastTone, number> = {
  success: 2800,
  error: 4500,
};

const MAX_VISIBLE = 3;

interface TimerState {
  timer?: ReturnType<typeof setTimeout>;
  startedAt: number;
  remainingMs: number;
}

let seq = 0;
let items: ToastItem[] = [];
const timers = new Map<string, TimerState>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function clearTimer(id: string) {
  const entry = timers.get(id);
  if (entry?.timer !== undefined) clearTimeout(entry.timer);
  timers.delete(id);
}

function scheduleDismiss(id: string, ms: number) {
  clearTimer(id);
  if (ms <= 0) return;
  const startedAt = Date.now();
  const timer = setTimeout(() => dismiss(id), ms);
  timers.set(id, { timer, startedAt, remainingMs: ms });
}

function dismiss(id: string) {
  clearTimer(id);
  const next = items.filter((item) => item.id !== id);
  if (next.length === items.length) return;
  items = next;
  emit();
}

function push(tone: ToastTone, message: string, options: ToastOptions = {}): string {
  const trimmed = message.trim();
  if (!trimmed) return "";
  const durationMs = options.durationMs ?? DEFAULT_DURATION[tone];
  const existing = options.id
    ? items.find((item) => item.id === options.id)
    : items.find((item) => item.tone === tone && item.message === trimmed);

  if (existing) {
    const updated: ToastItem = { id: existing.id, message: trimmed, tone, durationMs };
    items = [...items.filter((item) => item.id !== existing.id), updated];
    scheduleDismiss(existing.id, durationMs);
    emit();
    return existing.id;
  }

  const id = options.id ?? `toast-${++seq}`;
  const nextItem: ToastItem = { id, message: trimmed, tone, durationMs };
  const next = [...items, nextItem];
  while (next.length > MAX_VISIBLE) {
    const evicted = next.shift();
    if (evicted) clearTimer(evicted.id);
  }
  items = next;
  scheduleDismiss(id, durationMs);
  emit();
  return id;
}

function pause(id: string) {
  const entry = timers.get(id);
  if (!entry || entry.timer === undefined) return;
  clearTimeout(entry.timer);
  const elapsed = Date.now() - entry.startedAt;
  entry.timer = undefined;
  entry.remainingMs = Math.max(400, entry.remainingMs - elapsed);
}

function resume(id: string) {
  const entry = timers.get(id);
  if (!entry || entry.timer !== undefined) return;
  scheduleDismiss(id, entry.remainingMs);
}

export const toast = {
  success: (message: string, options?: ToastOptions) => push("success", message, options),
  error: (message: string, options?: ToastOptions) => push("error", message, options),
  dismiss,
  pause,
  resume,
};

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToastSnapshot(): readonly ToastItem[] {
  return items;
}
