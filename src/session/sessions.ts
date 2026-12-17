import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { findEntry } from "../intake/project.ts";
import { FAILURE_KEPT_MS, IDLE_MS, MAX_PROJECTS } from "../limits.ts";
import { checkOutput } from "../model/write.ts";
import { ProjectThread, type ThreadWatch, type CacheOptions, type Exported, type ExportJob, type Progress, type QueryRequest, type SessionState, type ProjectStatus } from "./thread.ts";

/**
 * The projects a server holds, in its main thread. Each lives in a thread of its own; the main thread holds no model
 * and no facts, only this list, and answers server_info from it alone. One analysis runs at a time in the whole server:
 * the compiler process may take half of the machine.
 */

export interface SessionsOptions {
  maxProjects?: number;
  idleMs?: number;
  failureKeptMs?: number;
  /** What each project's thread may use, given its sessionId. */
  memoryMb?: (sessionId: string) => number;
  /** Another program in the place of the compiler's: for tests only. */
  worker?: string;
  /** Where analyses are kept between servers; without it, nothing is kept. */
  cache?: CacheOptions;
  /** How loaded projects are watched; without it, they are not. */
  watch?: ThreadWatch;
}

/** What a call brings besides its job. */
export interface CallOptions {
  onProgress?: Progress;
  /** Ends the call, and nothing is written for it; the analysis goes on for the next call. */
  signal?: AbortSignal;
}

/** A project for server_info; with a store, what it says of it. */
export type ProjectItem = { sessionId: string } & Partial<ProjectStatus> & (
  | { state: "loading"; stage: string; done: number; total: number; seconds: number }
  | {
    state: "current"; files: number; types?: number; members?: number; revision: string; analyzedAt: string; seconds: number;
    memoryMb: number; filesWithoutRelations: number; analyses: number;
  }
  | { state: "checked"; at: string }
  | { state: "failed"; message: string }
);

interface Session {
  key: string;
  sessionId: string;
  thread: ProjectThread;
  state: SessionState;
  lastUsed: number;
  calls: number;
  idle: NodeJS.Timeout | undefined;
  status: ProjectStatus | undefined;
}

/** One after the other, in the order asked. */
export class Turns {
  private isTaken = false;
  private readonly waiting: (() => void)[] = [];

  /** Waits for the turn and hands back what ends it. `signal` stops the wait. */
  take(signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason as Error);
      const give = () => {
        signal?.removeEventListener("abort", leave);
        this.isTaken = true;
        let isGiven = false;
        resolve(() => {
          if (isGiven) return;
          isGiven = true;
          this.isTaken = false;
          this.waiting.shift()?.();
        });
      };
      const leave = () => {
        this.waiting.splice(this.waiting.indexOf(give), 1);
        reject(signal!.reason as Error);
      };
      if (!this.isTaken) return give();
      this.waiting.push(give);
      signal?.addEventListener("abort", leave, { once: true });
    });
  }

  /** Whether nobody has or waits for a turn. */
  get isFree(): boolean {
    return !this.isTaken && this.waiting.length === 0;
  }
}

export class Sessions {
  private readonly sessions = new Map<string, Session>();
  private readonly failures = new Map<string, { sessionId: string; message: string; until: number }>();
  private readonly compiler = new Turns();
  /** One call at a time writes a file: two can name the same one, also through different projects. */
  private readonly files = new Map<string, Turns>();
  private readonly options: Required<Omit<SessionsOptions, "memoryMb" | "worker" | "cache" | "watch">> & Pick<SessionsOptions, "memoryMb" | "worker" | "cache" | "watch">;
  private isClosed = false;

  constructor(options: SessionsOptions = {}) {
    this.options = { maxProjects: MAX_PROJECTS, idleMs: IDLE_MS, failureKeptMs: FAILURE_KEPT_MS, ...options };
  }

  /** Writes a model of the project `sessionId` names: an absolute path of a folder, a package.json or a tsconfig.json. */
  async export(sessionId: string, job: ExportJob, call: CallOptions = {}): Promise<Exported> {
    // The cheap questions first: a wrong place costs no analysis.
    checkOutput(job.out, { createFolders: job.createFolders ?? false });
    const session = this.sessionOf(sessionId);
    session.calls++;
    this.touch(session);
    const key = fileKey(job.out);
    const file = this.files.get(key) ?? new Turns();
    this.files.set(key, file);
    try {
      const release = await file.take(call.signal);
      try {
        // The lock is held until the thread has let the job go: a cancelled call leaves no draft for the next to meet.
        return await session.thread.export(job, call.onProgress, call.signal);
      } finally {
        release();
      }
    } finally {
      if (file.isFree) this.files.delete(key);
      session.calls--;
      this.touch(session);
    }
  }

  /**
   * Answers a query on the project `sessionId` names. Without one, on the one project that is loaded: a query on nothing,
   * or on one of several, is refused with what to pass. A project that is not loaded yet is analysed first.
   */
  async query(sessionId: string | undefined, request: QueryRequest, call: Pick<CallOptions, "signal"> = {}): Promise<object> {
    const session = this.sessionOf(sessionId ?? this.only());
    session.calls++;
    this.touch(session);
    try {
      return await session.thread.query(request, call.signal);
    } finally {
      session.calls--;
      this.touch(session);
    }
  }

  /** The sessionId of the one project loaded. */
  private only(): string {
    const loaded = this.loaded;
    if (loaded.length === 1) return loaded[0]!;
    if (loaded.length === 0) throw new Error("No project is loaded. Pass sessionId: the absolute path of a folder, a package.json or a tsconfig.json.");
    throw new Error(`${loaded.length} projects are loaded. Pass sessionId, one of: ${loaded.join(", ")}`);
  }

  /** The projects loaded now, and those that failed a short while ago. */
  items(): ProjectItem[] {
    const now = Date.now();
    const items: ProjectItem[] = [...this.sessions.values()].map(({ sessionId, state, status }) => {
      const stored = status ?? {};
      if (state.state === "loading") {
        const { stage, done, total, since } = state;
        return { sessionId, ...stored, state: "loading", stage, done, total, seconds: seconds(now - since) };
      }
      if (state.state === "checked") return { sessionId, ...stored, ...state };
      const { state: _, ms, ...rest } = state;
      return { sessionId, ...stored, state: "current", ...rest, seconds: seconds(ms) };
    });
    for (const [key, failure] of this.failures) {
      if (failure.until <= now) this.failures.delete(key);
      else items.push({ sessionId: failure.sessionId, state: "failed", message: failure.message });
    }
    return items;
  }

  /** The loaded projects as their sessionId: those analysed, or being analysed. */
  get loaded(): string[] {
    return [...this.sessions.values()].filter(s => s.state.state !== "checked").map(s => s.sessionId);
  }

  /** Ends every project and its compiler process, without writing the store: a server that ends should end at once. */
  async close(): Promise<void> {
    this.isClosed = true;
    await Promise.all([...this.sessions.values()].map(s => this.unload(s, "The server is closing.", false)));
  }

  private sessionOf(sessionId: string): Session {
    if (this.isClosed) throw new Error("The server is closing.");
    const entry = findEntry(sessionId);
    const key = keyOf(join(entry.root, entry.file ?? ""));
    const failure = this.failures.get(key);
    if (failure && failure.until > Date.now()) throw new Error(failure.message);
    this.failures.delete(key);
    const known = this.sessions.get(key);
    if (known) return known;

    if (this.sessions.size >= this.options.maxProjects) {
      const byAge = [...this.sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed);
      const oldest = byAge.find(s => s.calls === 0) ?? byAge[0]!;
      void this.unload(oldest, `EcmaScope holds ${this.options.maxProjects} projects at a time, and another one was asked for. Call again to load this one anew.`);
    }
    const session: Session = {
      key, sessionId, lastUsed: Date.now(), calls: 0, idle: undefined, status: undefined,
      state: { state: "loading", stage: "intake", done: 0, total: 0, since: Date.now() },
      thread: new ProjectThread(sessionId, {
        ...(this.options.memoryMb === undefined ? {} : { memoryMb: this.options.memoryMb(sessionId) }),
        ...(this.options.worker === undefined ? {} : { worker: this.options.worker }),
        ...(this.options.cache ? { cache: this.options.cache } : {}),
        ...(this.options.watch === undefined ? {} : { watch: this.options.watch }),
        permit: () => this.compiler.take(),
        onState: state => { session.state = state; },
        onStatus: status => { session.status = status; },
        onEnded: e => {
          this.forget(session);
          this.failures.set(key, { sessionId, message: e.message, until: Date.now() + this.options.failureKeptMs });
        },
      }),
    };
    this.sessions.set(key, session);
    return session;
  }

  private touch(session: Session): void {
    session.lastUsed = Date.now();
    clearTimeout(session.idle);
    if (session.calls > 0) return;
    session.idle = setTimeout(() => {
      if (session.calls === 0) void this.unload(session, "The project was let go after a while without calls. Call again to load it anew.");
    }, this.options.idleMs);
    // Waiting for nobody keeps no server alive.
    session.idle.unref();
  }

  /** Lets a project go; `save`: what it holds and the store not yet is written first. */
  private unload(session: Session, reason: string, save = true): Promise<void> {
    this.forget(session);
    return session.thread.close(reason, { save });
  }

  private forget(session: Session): void {
    clearTimeout(session.idle);
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
  }
}

/** The file a path names, the same however it is written: the real path of the folder that exists, and the rest. */
function fileKey(path: string): string {
  const given = resolve(path);
  let folder = dirname(given), rest = basename(given);
  for (;;) {
    try {
      return keyOf(join(realpathSync.native(folder), rest));
    } catch {
      if (dirname(folder) === folder) return keyOf(given);
      rest = join(basename(folder), rest);
      folder = dirname(folder);
    }
  }
}

/** Windows and macOS do not tell upper from lower case in paths. */
function keyOf(path: string): string {
  return process.platform === "win32" || process.platform === "darwin" ? path.toLowerCase() : path;
}

function seconds(ms: number): number {
  return Math.round(ms / 100) / 10;
}
