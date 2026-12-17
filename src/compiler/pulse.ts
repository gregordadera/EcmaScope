import type { WorkerMessage } from "./facts.ts";

/**
 * The compiler can work for minutes without finishing a file: while it builds a program of ten thousand files, or relates
 * one file whose types take long. From within that work it tells, at most once a second, that it is still at it. Each
 * message it sends carries the processor time of its thread (worker.ts): so the client tells a compiler that a busy
 * machine slows down from one that is stuck.
 */

/** At most one sign of life in this time. */
const EVERY_MS = 1000;

let tell: ((message: WorkerMessage) => void) | undefined;
let next = 0;

/** Where signs of life go. Until this is called, there are none: the code can also run where no client listens. */
export function startPulses(send: (message: WorkerMessage) => void): void {
  tell = send;
}

/** Called from within long work, as often as it likes. */
export function pulse(): void {
  if (!tell) return;
  const now = performance.now();
  if (now < next) return;
  next = now + EVERY_MS;
  tell({ type: "alive" });
}

/** Milliseconds of processor time of this thread. Those of other threads, such as the garbage collector's, do not count. */
export function cpuMs(): number {
  const { user, system } = process.threadCpuUsage();
  return Math.round((user + system) / 1000);
}
