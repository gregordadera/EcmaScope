import { extname } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { PROJECT_MEMORY_MB } from "../limits.ts";
import type { QueryRequest } from "../query/answers.ts";
import { ProjectSession, type Exported, type ExportJob, type SessionState, type Stage, type ProjectStatus, type Written } from "./session.ts";
import { Store } from "./store.ts";
import type { WatchKind } from "./watch.ts";

/**
 * A project lives in a thread of its own. V8 ends a process that runs out of memory at once, without a word that a user
 * could act on; a thread with a limit of its own fails instead, and only that project is lost. The thread keeps what it
 * analysed between jobs.
 */

export type { Exported, ExportJob, SessionState, Stage, ProjectStatus, Unchanged, Written } from "./session.ts";
export type { QueryRequest } from "../query/answers.ts";

export type Progress = (done: number, total: number, stage: Stage) => void;

/** Waits until the compiler may be started and hands back what ends that time. */
export type Permit = () => Promise<() => void>;

/** The project ran out of the memory its thread may use. */
export class OutOfMemory extends Error {}

type ToThread =
  | { type: "job"; id: number; job: ExportJob }
  | { type: "query"; id: number; request: QueryRequest }
  | { type: "cancel"; id: number }
  | { type: "permitted" }
  /** `save`: what is held and not stored yet is written first. */
  | { type: "close"; save: boolean };

type FromThread =
  | { type: "permit" }
  | { type: "released" }
  /** With an id for one job only, else for every job that waits for the analysis. */
  | { type: "progress"; id?: number; done: number; total: number; stage: Stage }
  | { type: "state"; state: SessionState }
  | { type: "status"; status: ProjectStatus }
  | { type: "written"; id: number; written: Exported }
  | { type: "answered"; id: number; answer: object }
  | { type: "failed"; id: number; message: string };

export interface ThreadOptions {
  /** What the thread may use. */
  memoryMb?: number;
  /** One analysis at a time: without it, this thread is alone. */
  permit?: Permit;
  onState?: (state: SessionState) => void;
  /** The thread ended other than by `close`: every job it had is refused with `failure`. */
  onEnded?: (failure: Error) => void;
  /** Another program in the place of the compiler's: for tests only. */
  worker?: string;
  /** Where the analysis is kept between servers; without it, nothing is kept. */
  cache?: CacheOptions;
  /** How the project is watched; `false`: not at all (--no-watch). Without it, not either: a command that ends needs no watcher. */
  watch?: ThreadWatch;
  onStatus?: (status: ProjectStatus) => void;
}

/** How a thread watches its project: what of WatchOptions can be sent to it. */
export type ThreadWatch = false | { kind?: WatchKind; quietMs?: number };

/** The store of analyses (src/session/store.ts) a thread uses. */
export interface CacheOptions {
  folder: string;
  megabytes: number;
  /** In the place of SAVE_EVERY_MS: for tests only. */
  saveEveryMs?: number;
}

interface Waiting {
  resolve: (result: never) => void;
  reject: (reason: Error) => void;
  onProgress: Progress | undefined;
}

/** A project's thread, seen from the main thread. Close it in the end. */
export class ProjectThread {
  private readonly worker: Worker;
  private readonly jobs = new Map<number, Waiting>();
  private nextId = 1;
  private release: (() => void) | undefined;
  private failure: Error | undefined;
  private isClosed = false;
  readonly memoryMb: number;
  readonly ended: Promise<void>;

  constructor(entry: string, options: ThreadOptions = {}) {
    this.memoryMb = options.memoryMb ?? PROJECT_MEMORY_MB;
    // The same file: .ts when run from source, .js when built.
    this.worker = new Worker(new URL(`./thread${extname(import.meta.url)}`, import.meta.url), {
      workerData: { entry, worker: options.worker, cache: options.cache, watch: options.watch }, resourceLimits: { maxOldGenerationSizeMb: this.memoryMb },
      // The standard output of a server is its protocol: what the thread writes there is dropped.
      stdout: true, stderr: false,
    });
    this.worker.stdout.resume();
    const permit = options.permit ?? (() => Promise.resolve(() => {}));
    this.worker.on("message", (message: FromThread) => {
      if (message.type === "permit") {
        void permit().then(release => {
          if (this.failure || this.isClosed) return release();
          this.release = release;
          this.send({ type: "permitted" });
        });
      } else if (message.type === "released") this.releasePermit();
      else if (message.type === "progress") {
        const jobs = message.id === undefined ? [...this.jobs.values()] : [this.jobs.get(message.id)];
        for (const job of jobs) job?.onProgress?.(message.done, message.total, message.stage);
      }
      else if (message.type === "state") options.onState?.(message.state);
      else if (message.type === "status") options.onStatus?.(message.status);
      else {
        const job = this.jobs.get(message.id);
        this.jobs.delete(message.id);
        if (message.type === "written") job?.resolve(message.written as never);
        else if (message.type === "answered") job?.resolve(message.answer as never);
        else job?.reject(new Error(message.message));
      }
    });
    this.worker.on("error", e => {
      this.failure = (e as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY"
        ? new OutOfMemory(`The project needs more memory than EcmaScope may use here (${this.memoryMb} MB, a quarter of this machine). Name a part of it instead: the folder of a package, or a tsconfig.json.`)
        : e;
    });
    this.ended = new Promise(done => this.worker.once("exit", () => {
      this.releasePermit();
      const failure = this.failure ?? new Error(this.isClosed ? "The project was closed." : "The project's thread ended without a word.");
      this.failure = failure;
      for (const job of this.jobs.values()) job.reject(failure);
      this.jobs.clear();
      if (!this.isClosed) options.onEnded?.(failure);
      done();
    }));
  }

  /**
   * Writes a model; jobs that come while the project is analysed wait for that analysis. `signal` cancels the job: it
   * settles once the thread has let it go, and nothing is written for it then; the analysis goes on.
   */
  export(job: ExportJob, onProgress?: Progress, signal?: AbortSignal): Promise<Exported> {
    return this.ask<Exported>(id => ({ type: "job", id, job }), onProgress, signal);
  }

  /** Answers a query from the project's model; one that comes while the project is analysed waits for that analysis. */
  query(request: QueryRequest, signal?: AbortSignal): Promise<object> {
    return this.ask<object>(id => ({ type: "query", id, request }), undefined, signal);
  }

  private ask<T>(message: (id: number) => ToThread, onProgress: Progress | undefined, signal: AbortSignal | undefined): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.failure || this.isClosed) return reject(this.failure ?? new Error("The project was closed."));
      signal?.throwIfAborted();
      const id = this.nextId++;
      const cancel = () => this.send({ type: "cancel", id });
      signal?.addEventListener("abort", cancel, { once: true });
      const end = () => signal?.removeEventListener("abort", cancel);
      this.jobs.set(id, {
        resolve: (result: T) => { end(); resolve(result); },
        // The thread says why in words; the caller knows the reason it gave.
        reject: reason => { end(); reject(signal?.aborted ? signal.reason as Error : reason); },
        onProgress,
      });
      this.send(message(id));
    });
  }

  get isBusy(): boolean {
    return this.jobs.size > 0;
  }

  /**
   * Stops what runs, the compiler process with it, and ends the thread. Jobs that wait are refused with `reason`. `save`:
   * what the project holds and the store not yet is written first, which can take seconds; a server that ends does not wait.
   */
  close(reason = "The project was closed.", options: { save?: boolean } = {}): Promise<void> {
    if (!this.isClosed) {
      this.isClosed = true;
      this.failure ??= new Error(reason);
      const save = options.save ?? false;
      this.send({ type: "close", save });
      // A thread that does not end by itself in a few seconds is ended; one that writes the store gets a minute.
      const timer = setTimeout(() => void this.worker.terminate(), save ? 60_000 : 5000);
      void this.ended.then(() => clearTimeout(timer));
    }
    return this.ended;
  }

  private send(message: ToThread): void {
    this.worker.postMessage(message);
  }

  private releasePermit(): void {
    this.release?.();
    this.release = undefined;
  }
}

/** Exports and writes one model in a thread, as the command line does; rejects with the signal's reason when it is stopped. */
export async function exportInThread(entry: string, job: Omit<ExportJob, "unlessRevision">, options: { signal: AbortSignal; onProgress?: Progress; memoryMb?: number; cache?: CacheOptions }): Promise<Written> {
  const thread = new ProjectThread(entry, { ...(options.memoryMb === undefined ? {} : { memoryMb: options.memoryMb }), ...(options.cache ? { cache: options.cache } : {}) });
  const stop = () => void thread.close();
  options.signal.addEventListener("abort", stop, { once: true });
  try {
    // Without unlessRevision there is always a file.
    const written = await thread.export(job, options.onProgress) as Written;
    // What was analysed is kept for the next start, unless the command is stopped.
    await thread.close(undefined, { save: !options.signal.aborted });
    return written;
  } catch (e) {
    throw options.signal.aborted ? options.signal.reason as Error : e;
  } finally {
    options.signal.removeEventListener("abort", stop);
    await thread.close();
  }
}

// ---- in the thread ----

if (!isMainThread && parentPort) {
  const port = parentPort;
  const { entry, worker, cache, watch } = workerData as { entry: string; worker: string | undefined; cache: CacheOptions | undefined; watch: ThreadWatch | undefined };
  const send = (message: FromThread) => port.postMessage(message);
  const stop = new AbortController();
  let permitted: (() => void) | undefined;
  const session = new ProjectSession(entry, {
    permit: () => new Promise(resolve => {
      permitted = () => resolve(() => send({ type: "released" }));
      send({ type: "permit" });
    }),
    progress: (done, total, stage) => send({ type: "progress", done, total, stage }),
    state: state => send({ type: "state", state }),
    status: status => send({ type: "status", status }),
  }, stop.signal, {
    ...(worker === undefined ? {} : { worker }),
    ...(watch === undefined ? {} : { watch }),
    ...(cache ? { store: new Store({ folder: cache.folder, megabytes: cache.megabytes }), ...(cache.saveEveryMs === undefined ? {} : { saveEveryMs: cache.saveEveryMs }) } : {}),
  });
  const running = new Set<Promise<unknown>>();
  const calls = new Map<number, AbortController>();
  port.on("message", (message: ToThread) => {
    if (message.type === "permitted") permitted?.();
    else if (message.type === "cancel") calls.get(message.id)?.abort(new Error("The call was cancelled."));
    else if (message.type === "close") {
      stop.abort(new Error("The project was closed."));
      // One that waits to start may go on: it ends at once.
      permitted?.();
      // What runs ends on the signal, and the compiler process with it; then what is held is stored, if asked.
      void Promise.allSettled(running).then(() => session.close(message.save)).finally(() => port.close());
    } else {
      const { id } = message, call = new AbortController();
      calls.set(id, call);
      const job = (message.type === "query"
        ? session.query(message.request, { signal: call.signal }).then(answer => send({ type: "answered", id, answer }))
        : session.export(message.job, { signal: call.signal, onWrite: () => send({ type: "progress", id, done: 0, total: 0, stage: "write" }) })
          .then(written => send({ type: "written", id, written })))
        .catch((e: unknown) => send({ type: "failed", id, message: e instanceof Error ? e.message : String(e) }));
      running.add(job);
      void job.finally(() => {
        running.delete(job);
        calls.delete(id);
      });
    }
  });
}
