import type { Stage } from "../session/thread.ts";

/** One progress notification: a number that rises over the whole call, out of `total` when it is known. */
export interface Step {
  progress: number;
  total?: number;
  message: string;
}

/** At most one notification in this time: a host shows them, and a large project has tens of thousands of files. */
const EVERY_MS = 1000;

/**
 * At least one notification in this time. Hosts give up on a call that is silent for long, often after 60 seconds, and
 * a call can be silent for longer: while the inputs are looked at or stamped, while the compiler builds a program of
 * ten thousand files or works on one, and while a large model is written.
 */
export const ALIVE_MS = 5000;

/** What a call tells or adds to: the stage it was in last, and what it did there. */
type Latest = { done: number; total: number; stage: Stage };

/**
 * Turns what the analysis tells into the progress of one call. The number rises with every notification, as MCP asks:
 * the files to read, then those to relate, then 1 for writing and 1 once it is written. When nothing was told for
 * ALIVE_MS, a notification says what the call is doing and for how long, with a number that rises by less than 1, so that
 * the next file still counts. The notifications "Writing" and "Written" are always sent, so that the progress ends at its
 * total. Close it at the end of the call.
 */
export class CallProgress {
  private readonly send: (step: Step) => void;
  private readonly now: () => number;
  private readonly aliveMs: number;
  /** The number sent last, and the whole number it is in. */
  private last = -1;
  private whole = 0;
  /** Notifications that only told that the call is alive, since the last step. */
  private alive = 0;
  private lastTotal: number | undefined;
  private lastAt: number;
  /** When the stage or the number of files last changed. */
  private stepAt: number;
  private read = 0;
  private relate = 0;
  private timer: NodeJS.Timeout | undefined;
  /** What was told last, sent or not, for a call that answers before it ends. */
  latest: Latest | undefined;

  /** `aliveMs` 0: no notification only to tell that the call is alive. */
  constructor(send: (step: Step) => void, now: () => number = Date.now, aliveMs = ALIVE_MS) {
    this.send = send;
    this.now = now;
    this.aliveMs = aliveMs;
    this.lastAt = this.stepAt = now();
    this.arm();
  }

  take(done: number, total: number, stage: Stage | "written"): void {
    if (stage !== "written" && (this.latest?.stage !== stage || this.latest.done !== done || this.latest.total !== total)) this.stepAt = this.now();
    if (stage !== "written") this.latest = { done, total, stage };
    let step: Step;
    if (stage === "waiting") step = { progress: 0, message: "Waiting for another analysis" };
    else if (stage === "read") {
      this.read = total;
      // How many files are related is known once they are read: as many, at most.
      step = { progress: done, total: 2 * total + 2, message: `Reading ${done} of ${total} files` };
    } else if (stage === "relate") {
      this.relate = total;
      step = { progress: this.read + done, total: this.read + total + 2, message: `Relating ${done} of ${total} files` };
    } else if (stage === "write" || stage === "written") {
      const all = this.read + this.relate + 2;
      step = stage === "write" ? { progress: all - 1, total: all, message: "Writing" } : { progress: all, total: all, message: "Written" };
    } else return;
    if (step.progress <= this.last) return;
    const now = this.now();
    if (stage !== "write" && stage !== "written" && now - this.lastAt < EVERY_MS) return;
    this.whole = step.progress;
    this.alive = 0;
    this.notify(step, now);
  }

  /** Ends the notifications of this call. */
  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The answer of a call that did not wait for the end: how far the analysis is, and what to do. */
  stillAnalysing(seconds: number): string {
    const { done = 0, total = 0, stage = "intake" } = this.latest ?? {};
    const where = stage === "read" || stage === "relate" ? `: ${done} of ${total} files ${stage === "read" ? "read" : "related"}` : stage === "waiting" ? ": it waits for the analysis of another project" : "";
    return `Still analysing${where} after ${seconds} s. The analysis goes on. Call export_model again with the same arguments.`;
  }

  private notify(step: Step, now: number): void {
    this.last = step.progress;
    this.lastTotal = step.total;
    this.lastAt = now;
    this.send(step);
    this.arm();
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (this.aliveMs <= 0) return;
    this.timer = setTimeout(() => this.keepAlive(), this.aliveMs);
    this.timer.unref();
  }

  /** Half the way to the next whole number, then two thirds, three quarters: it rises, and never reaches the next file. */
  private keepAlive(): void {
    this.alive++;
    const now = this.now();
    const seconds = Math.round((now - this.stepAt) / 1000);
    this.notify({
      progress: Math.max(0, this.whole) + 1 - 1 / (this.alive + 1),
      ...(this.lastTotal === undefined ? {} : { total: this.lastTotal }),
      message: `${describe(this.latest)} (working, ${seconds} s since the last step)`,
    }, now);
  }
}

function describe(latest: Latest | undefined): string {
  switch (latest?.stage) {
    case "waiting": return "Waiting for another analysis";
    case "read": return `Reading ${latest.done} of ${latest.total} files`;
    case "relate": return `Relating ${latest.done} of ${latest.total} files`;
    case "write": return "Writing";
    default: return "Looking at the project's files";
  }
}
