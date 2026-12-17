import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
import type { Analysis } from "../analysis.ts";
import { Compiler } from "../compiler/client.ts";
import { findEntry, openProject } from "../intake/project.ts";
import { FRESH_MS, MAX_FILES, QUERY_WAIT_MS, SAVE_EVERY_MS } from "../limits.ts";
import { buildModel, revisionOf, stampHalf } from "../model/build.ts";
import { readHead } from "../model/head.ts";
import type { Model } from "../model/model.ts";
import { partsOf, type Part } from "../model/parts.ts";
import { writeModel } from "../model/write.ts";
import { answer, type QueryRequest } from "../query/answers.ts";
import { QueryIndex } from "../query/index.ts";
import { VERSION } from "../version.ts";
import { analyze, type AnalysisMeasures } from "./analyze.ts";
import { changedSince, cover, fromTop, hashOf, isSame, stampOf, take, type Snapshot, type Taken } from "./stamp.ts";
import type { Store, StoreKey } from "./store.ts";
import { Watcher, type Watch, type WatchKind } from "./watch.ts";

/** What a caller wants written. */
export interface ExportJob {
  out: string;
  include: readonly Part[];
  /** The time written into the model; now, unless a test wants the same file twice. */
  analyzedAt?: string;
  /** Missing folders of `out` are made (export_model); the command line leaves that to its user. */
  createFolders?: boolean;
  /** The revision of the caller's file, with the same parts: if the project still has it, nothing is written. */
  unlessRevision?: string;
}

/** What was written, in the words of the answer of export_model. */
export interface Written {
  outputPath: string;
  revision: string;
  parts: string[];
  counts: Model["source"]["counts"];
  warnings: string[];
}

/** Nothing was written: the project still has the revision the caller named. */
export interface Unchanged {
  outputPath: string;
  revision: string;
  /** Known from the analysis, or from a model at the output path. */
  parts?: string[];
  unchanged: true;
  /** false: decided before the project was analysed. */
  loaded: boolean;
}

export type Exported = Written | Unchanged;

/** `waiting`: for another analysis, as only one runs at a time. `write`: for one call, its file. */
export type Stage = "waiting" | "intake" | "read" | "relate" | "write";

/** How far a project is, for server_info. Times are milliseconds since 1970. */
export type SessionState =
  | { state: "loading"; stage: Exclude<Stage, "write">; done: number; total: number; since: number }
  | {
    state: "current"; files: number; filesWithoutRelations: number; revision: string; analyzedAt: string; ms: number;
    memoryMb: number; analyses: number; types?: number; members?: number;
    /** The last analysis kept what still held: how many files it read again, and how many programs it related again. */
    refreshed?: { files: number; programs: number };
  }
  /** Its inputs were compared with a revision, and found the same: nothing of it is loaded. */
  | { state: "checked"; at: string };

/** What the session says of its store and its watcher, for server_info. */
export interface ProjectStatus {
  /** What is held came from the store, refreshed perhaps since; a full analysis makes it false. */
  restored: boolean;
  /** Why what was stored was not used. */
  restoredNote?: string;
  /** It is being written to the store now. */
  saving: boolean;
  /** Why it could not be stored the last time. */
  savedNote?: string;
  /** A watcher tells the session of changes, so that it refreshes before the next question (konzept/08, B1 to B7). */
  watching: boolean;
  /** Why it does not watch. */
  watchingNote?: string;
}

/** How the session watches its project; `false`: it does not. */
export type WatchOptions = false | {
  /** By default the way of the system (src/session/watch.ts). */
  kind?: WatchKind;
  quietMs?: number;
  /** For tests: what stands in for fs.watch. */
  watch?: Watch;
};

/** An analysis with the stamp of its inputs, and what was taken of them: its snapshot tells whether they changed since. */
interface Known {
  analysis: Analysis;
  stamp: string | undefined;
  taken: Taken;
  /** When the snapshot was taken: an input changed within the 2 s before can have changed again unseen. */
  takenAt: number;
  /** The model with all parts and the index of its relations: made at the first query, and gone with the analysis. */
  queries?: QueryIndex;
  /** When the analysis was done. */
  at: Date;
}

/** What the session needs from the thread it lives in. */
export interface SessionHost {
  /** Waits until this project may start the compiler: one analysis at a time in the whole server. */
  permit(): Promise<() => void>;
  progress(done: number, total: number, stage: Exclude<Stage, "write">): void;
  state(state: SessionState): void;
  /** Told whenever what the session says of its store changes. */
  status?(status: ProjectStatus): void;
}

/** What one call brings besides its job. */
export interface Call {
  /** Ends the call: nothing is written for it. An analysis it waits for goes on, for the next call. */
  signal?: AbortSignal;
  /** Told when the file of this call is written. */
  onWrite?: () => void;
}

export interface SessionOptions {
  /** Another program in the place of the compiler's: for tests only. */
  worker?: string;
  /** In the place of QUERY_WAIT_MS and FRESH_MS: for tests only. */
  queryWaitMs?: number;
  freshMs?: number;
  /** Where the analysis is kept between servers (konzept/08, P1 to P8); without it, nothing is kept. */
  store?: Store;
  /** In the place of SAVE_EVERY_MS: for tests only. */
  saveEveryMs?: number;
  /** Without it the session does not watch: a server watches by default, and --no-watch says so (WatchOptions false). */
  watch?: WatchOptions;
}

/** An input whose time lies so close before its snapshot was taken can have changed again within the same tick of the clock. */
const RACY_MS = 2000;

/**
 * One project in its thread: it analyses it and keeps what the analysis found, so that a model with other parts or a
 * second file costs no new analysis while the project is unchanged. Jobs that come while an analysis runs wait for it,
 * and none starts a second one.
 */
export class ProjectSession {
  private readonly entry: string;
  private readonly host: SessionHost;
  private readonly signal: AbortSignal;
  private readonly worker: string | undefined;
  private running: Promise<Known> | undefined;
  private known: Known | undefined;
  /** When the inputs of `known` were last found unchanged. */
  private checkedAt = 0;
  /** The look at the inputs of an analysis that is under way. */
  private checking: { known: Known; looked: Promise<boolean> } | undefined;
  /** The last stamp taken without an analysis, and the snapshot it was taken with. */
  private stamped: { half: string; snapshot: Snapshot } | undefined;
  private analyses = 0;
  private current: Extract<SessionState, { state: "current" }> | undefined;
  /** How far the analysis that runs is, and since when it is at its stage: for the answer of a query that cannot wait. */
  private loading: { stage: Exclude<Stage, "write">; done: number; total: number; since: number } | undefined;
  private queryWaitMs: number;
  private readonly freshMs: number;
  private readonly store: Store | undefined;
  private readonly saveEveryMs: number;
  private storeKey: StoreKey | undefined;
  /** The store is read once, at the first call that needs an analysis; with unlessRevision its head alone first. */
  private restoring: Promise<void> | undefined;
  private headRead: Promise<{ revision: string; stamp: string; snapshot: Snapshot } | undefined> | undefined;
  private status: ProjectStatus = { restored: false, saving: false, watching: false };
  private readonly watchOptions: WatchOptions | undefined;
  private watcher: Watcher | undefined;
  /** Calls under way: what is held is stored once they are answered. */
  private calls = 0;
  /** Counts each change of what is held; `savedChange` is the one stored last. */
  private change = 0;
  private savedChange = 0;
  private savedAt = 0;
  private isSaveDue = false;
  private saveTimer: NodeJS.Timeout | undefined;
  private saving: Promise<void> | undefined;
  private isClosed = false;

  /** `signal` ends the analysis: the thread is closed. */
  constructor(entry: string, host: SessionHost, signal: AbortSignal, options: SessionOptions = {}) {
    this.entry = entry;
    this.host = host;
    this.signal = signal;
    this.worker = options.worker;
    this.queryWaitMs = options.queryWaitMs ?? QUERY_WAIT_MS;
    this.freshMs = options.freshMs ?? FRESH_MS;
    this.store = options.store;
    this.saveEveryMs = options.saveEveryMs ?? SAVE_EVERY_MS;
    this.watchOptions = options.watch;
    if (this.watchOptions === false) this.status.watchingNote = "Watching is off (--no-watch): changes are found when a question comes.";
    signal.addEventListener("abort", () => this.stopWatching(), { once: true });
  }

  async export(job: ExportJob, call: Call = {}): Promise<Exported> {
    return this.counted(() => this.exportNow(job, call));
  }

  /** Counts a call while it runs: the store is written when none is under way, not while one waits for its answer. */
  private async counted<T>(work: () => Promise<T>): Promise<T> {
    this.calls++;
    try {
      return await work();
    } finally {
      this.calls--;
      this.trySave();
    }
  }

  private async exportNow(job: ExportJob, call: Call): Promise<Exported> {
    const parts = partsOf(job.include);
    const asked = job.unlessRevision !== undefined && agrees(job.out, job.unlessRevision, parts) ? job.unlessRevision : undefined;
    if (asked !== undefined && await until(this.isUnchanged(asked), call.signal)) {
      const head = readHead(job.out);
      return { outputPath: job.out, revision: asked, ...(head?.source.parts === undefined ? {} : { parts: head.source.parts as string[] }), unchanged: true, loaded: false };
    }
    const { analysis, stamp } = await until(this.fresh(), call.signal);
    const model = buildModel(analysis, { providerVersion: VERSION, analyzedAt: job.analyzedAt === undefined ? new Date() : new Date(job.analyzedAt), stamp }, job.include);
    const { revision, counts } = model.source;
    if (revision === asked) return { outputPath: job.out, revision, parts: model.source.parts, unchanged: true, loaded: true };
    call.onWrite?.();
    await writeModel(job.out, model, { createFolders: job.createFolders ?? false, ...(call.signal ? { signal: call.signal } : {}) });
    if (this.current?.revision === revision) {
      this.current.types = counts.types;
      if (model.source.parts.includes("members")) this.current.members = counts.members;
      this.host.state(this.current);
    }
    return { outputPath: job.out, revision, parts: model.source.parts, counts, warnings: model.warnings };
  }

  /**
   * Whether the project still has `revision`, told without an analysis: from the analysis in memory while its inputs are
   * unchanged, else from the stamp the revision carries. Nothing here starts the compiler on the project's code.
   */
  private async isUnchanged(revision: string): Promise<boolean> {
    // What runs will tell.
    if (this.running) return false;
    if (this.known && await this.isFresh(this.known)) return this.current?.revision === revision;
    const half = /^r2:([0-9a-f]{32})-[0-9a-f]{32}$/.exec(revision)?.[1];
    if (half === undefined) return false;
    // After a start: the head of the store tells, while the inputs are as its snapshot holds them (konzept/08, P6).
    if (!this.known && this.store && !this.restoring) {
      const head = await (this.headRead ??= this.readHead());
      if (head) {
        this.stamped = { half: stampHalf(head.stamp), snapshot: head.snapshot };
        this.host.state(this.current ?? { state: "checked", at: new Date().toISOString() });
        return head.revision === revision;
      }
    }
    if (this.stamped && await isSame(findEntry(this.entry), this.stamped.snapshot)) return this.stamped.half === half;
    if (!this.known) this.host.state({ state: "loading", stage: "intake", done: 0, total: 0, since: Date.now() });
    const { stamp, taken, at } = await this.stampNow();
    this.stamped = stamp === undefined ? undefined : { half: stampHalf(stamp), snapshot: taken.snapshot };
    if (this.known && this.known.stamp === stamp) {
      // Saved again, but the same: what is known is still current, with the files its programs loaded.
      cover(taken, this.known.analysis.project, this.known.analysis.related.loaded.flatMap(l => l.files));
      this.known.taken = taken;
      this.known.takenAt = at;
      this.checkedAt = at;
      this.changed("refresh");
    }
    this.host.state(this.current ?? { state: "checked", at: new Date().toISOString() });
    return this.stamped?.half === half;
  }

  /**
   * Answers a query from the model of the project. It starts no compiler of its own: it waits for the analysis that runs, or
   * starts one as export_model would. The state it answers from can be up to FRESH_MS old. A new state that takes longer
   * than QUERY_WAIT_MS is not waited for: the answer is from the state before, marked stale, or, without one, says when to
   * ask again; the analysis goes on either way (konzept/07, 6.2).
   */
  query(request: QueryRequest, call: Call = {}): Promise<object> {
    return this.counted(() => this.queryNow(request, call));
  }

  private async queryNow(request: QueryRequest, call: Call): Promise<object> {
    const fresh = this.fresh(this.freshMs).then(known => ({ known }), (failed: Error) => ({ failed }));
    const done = await until(within(fresh, this.queryWaitMs), call.signal);
    if (done) {
      if ("failed" in done) throw done.failed;
      return answer(this.queriesOf(done.known), request);
    }
    const before = this.known;
    if (!before) throw new Error(this.stillAnalysing());
    const changed = await changedSince(findEntry(this.entry), before.taken.snapshot);
    return answer(this.queriesOf(before), request, changed.length > 0 ? { changedFiles: changed.length } : undefined);
  }

  /** What the analysis that runs does, and about when it is done. */
  private stillAnalysing(): string {
    const at = this.loading;
    const doing = !at || at.stage === "intake" ? "finding the files of the project"
      : at.stage === "waiting" ? "waiting for the analysis of another project"
        : `${at.stage === "read" ? "reading" : "relating"} files, ${at.done} of ${at.total}`;
    // From the pace of the stage so far; without one, half a minute.
    const pace = at && at.done > 0 && at.total > at.done ? (Date.now() - at.since) / at.done * (at.total - at.done) : 30_000;
    const seconds = Math.min(600, Math.max(10, Math.ceil(pace / 10_000) * 10));
    return `Still analysing: ${doing}. Ask again in about ${seconds} seconds.`;
  }

  /** What queries read of an analysis: its model with all parts, and its relations by either end. */
  private queriesOf(known: Known): QueryIndex {
    known.queries ??= new QueryIndex(buildModel(known.analysis, { providerVersion: VERSION, analyzedAt: known.at, stamp: known.stamp }), known.analysis);
    return known.queries;
  }

  /** The stamp of the project as it is now: the walk, the tsconfig files read by a compiler process that lives just for that, and the hashes. */
  private async stampNow(): Promise<{ stamp: string | undefined; taken: Taken; at: number }> {
    const entry = findEntry(this.entry);
    const compiler = new Compiler({ boundary: entry.top, signal: this.signal, ...this.compilerOptions() });
    try {
      const project = await openProject(entry, request => compiler.configs(request), MAX_FILES);
      const at = Date.now();
      const taken = take(project);
      return { stamp: stampOf(project, taken), taken, at };
    } finally {
      await compiler.close();
    }
  }

  /**
   * The analysis in memory while its inputs are unchanged; else the one that runs, or a new one. `background`: nobody
   * asked, the watcher did; its compiler runs below the normal priority, and stays so if a call comes meanwhile.
   */
  private async fresh(maxAgeMs = 0, background = false): Promise<Known> {
    if (this.store && !this.known && !this.running) await (this.restoring ??= this.restore());
    const known = this.running ? undefined : this.known;
    if (known && await this.isFresh(known, maxAgeMs) && !this.running) return known;
    this.running ??= this.analyse(background).finally(() => { this.running = undefined; });
    return this.running;
  }

  private compilerOptions(): { worker?: string } {
    return this.worker === undefined ? {} : { worker: this.worker };
  }

  /**
   * Looks at the inputs; calls that come while they are looked at wait for that look. With `maxAgeMs` a look that found
   * them unchanged so recently counts without another. export_model gives none: a file with a revision must not be stale,
   * and a file saved just after the last look would go unseen (konzept/07, 6.2). Queries may (FRESH_MS).
   */
  private isFresh(known: Known, maxAgeMs = 0): Promise<boolean> {
    const now = Date.now();
    if (now - this.checkedAt < maxAgeMs) return Promise.resolve(true);
    if (this.checking?.known !== known) {
      const looked = isSame(findEntry(this.entry), known.taken.snapshot).then(same => {
        if (same && this.known === known) this.checkedAt = now;
        return same;
      }).finally(() => { if (this.checking?.looked === looked) this.checking = undefined; });
      this.checking = { known, looked };
    }
    return this.checking!.looked;
  }

  private async analyse(background = false): Promise<Known> {
    const since = Date.now();
    this.loading = { stage: "waiting", done: 0, total: 0, since };
    this.host.state({ state: "loading", stage: "waiting", done: 0, total: 0, since });
    this.host.progress(0, 0, "waiting");
    const release = await this.host.permit();
    this.host.state({ state: "loading", stage: "intake", done: 0, total: 0, since });
    // The analysis before stays what queries answer from until this one is done; what of it still holds is kept.
    const before = this.known;
    let analysis: Analysis, taken: Taken | undefined, takenAt = 0, refreshed: AnalysisMeasures["refreshed"];
    try {
      analysis = await analyze(this.entry, {
        signal: this.signal, ...this.compilerOptions(), ...(background ? { lowPriority: true } : {}),
        ...(before ? { before: { analysis: before.analysis, taken: before.taken } } : {}),
        onProject: (_, inputs) => {
          takenAt = Date.now();
          taken = inputs;
        },
        onMeasured: measures => (refreshed = measures.refreshed),
        onProgress: (done, total, stage) => {
          this.loading = { stage, done, total, since: this.loading?.stage === stage ? this.loading.since : Date.now() };
          this.host.progress(done, total, stage);
          this.host.state({ state: "loading", stage, done, total, since });
        },
      });
    } catch (e) {
      // What was known may be stale now; what failed is not known.
      if (this.current) this.host.state(this.current);
      throw e;
    } finally {
      release();
      this.loading = undefined;
    }
    const { related, project } = analysis;
    const stamp = stampOf(project, taken!, analysis.read);
    if (before && analysis === before.analysis && stamp === before.stamp) {
      // Only times changed: what is known stays, with its model for queries.
      before.taken = taken!;
      before.takenAt = takenAt;
      this.checkedAt = takenAt;
      if (this.current) this.host.state(this.current = { ...this.current, refreshed: { files: 0, programs: 0 } });
      this.changed("refresh");
      this.watchInputs(before);
      return before;
    }
    this.analyses++;
    this.current = {
      state: "current", files: project.files.length, filesWithoutRelations: related.unrelated.length + related.slow.length,
      revision: revisionOf(analysis, VERSION, stamp), analyzedAt: new Date().toISOString(), ms: Date.now() - since,
      memoryMb: Math.round(getHeapStatistics().used_heap_size / 2 ** 20), analyses: this.analyses, ...(refreshed ? { refreshed } : {}),
    };
    this.host.state(this.current);
    this.known = { analysis, stamp, taken: taken!, takenAt, at: new Date(this.current.analyzedAt) };
    this.checkedAt = takenAt;
    if (!refreshed) this.tell({ restored: false });
    this.changed(refreshed ? "refresh" : "full");
    this.watchInputs(this.known);
    return this.known;
  }

  /**
   * Ends the session's work with its store. `save`: what is held and not stored yet is written first (the project is let
   * go); without it nothing more is written (the server ends, and should end at once).
   */
  async close(save: boolean): Promise<void> {
    this.stopWatching();
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (save) {
      await this.saving;
      if (this.change !== this.savedChange) await this.save();
    }
    this.isClosed = true;
  }

  /**
   * Watches the inputs of what is held, from the first analysis on; after a refresh the watcher takes the new snapshot
   * (Linux: new folders are watched). A project only checked against a revision is not loaded, and not watched (B5).
   */
  private watchInputs(known: Known): void {
    if (this.watchOptions === false && this.status.watchingNote !== undefined) return this.tell({});
    if (!this.watchOptions || this.isClosed || this.signal.aborted) return;
    const { project } = known.analysis;
    const watched = { inputs: known.taken.snapshot.stats.keys(), outputs: project.missing.outputs.map(o => fromTop(project, o.folder)) };
    if (this.watcher) return this.watcher.update(watched);
    const { kind, quietMs, watch } = this.watchOptions;
    this.watcher = new Watcher({
      top: known.taken.top, watched, onChange: () => this.onWatched(), onEnd: note => this.tell({ watching: false, watchingNote: note }),
      ...(kind === undefined ? {} : { kind }), ...(quietMs === undefined ? {} : { quietMs }), ...(watch === undefined ? {} : { watch }),
    });
    // It can end at once, before onEnd had anything to tell.
    this.tell(this.watcher.watching ? { watching: true, watchingNote: undefined } : { watching: false, watchingNote: this.watcher.note });
  }

  /**
   * The watcher heard a change: the same look as before an answer, and a refresh if the inputs changed. It never starts a
   * second analysis beside one that runs, and waits for its turn in the server like any other (B5).
   */
  private async onWatched(): Promise<void> {
    if (!this.known || this.isClosed || this.signal.aborted) return;
    await this.fresh(0, true);
  }

  private stopWatching(): void {
    this.watcher?.close();
    if (this.watcher) this.tell({ watching: false, watchingNote: undefined });
    this.watcher = undefined;
  }

  /** Changes what is said of the store; a note given as undefined is gone. */
  private tell(status: { [K in keyof ProjectStatus]?: ProjectStatus[K] | undefined }): void {
    const next = { ...this.status, ...status } as ProjectStatus;
    for (const key of ["restoredNote", "savedNote", "watchingNote"] as const) if (next[key] === undefined) delete next[key];
    this.status = next;
    this.host.status?.({ ...next });
  }

  private keyOfStore(): StoreKey {
    if (!this.storeKey) {
      const entry = findEntry(this.entry);
      this.storeKey = this.store!.keyOf(join(entry.root, entry.file ?? ""), entry.top);
    }
    return this.storeKey;
  }

  /** The head of what is stored, if the inputs are still as its snapshot holds them; else the body decides (restore). */
  private async readHead(): Promise<{ revision: string; stamp: string; snapshot: Snapshot } | undefined> {
    try {
      const found = await this.store!.readHead(this.keyOfStore());
      if (!found.value) {
        if (found.note !== undefined) this.tell({ restoredNote: found.note });
        return undefined;
      }
      const { revision, stamp, takenAt, snapshot: stored } = found.value;
      const snapshot = { walked: stored.walked, stats: new Map(stored.stats) };
      // An input changed just before the snapshot needs its content compared: the head does not hold it.
      if (racyOf(snapshot.stats, takenAt).length > 0) return undefined;
      return await isSame(findEntry(this.entry), snapshot) ? { revision, stamp, snapshot } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * What is stored becomes what is held (konzept/08, P5, point 6). Whether the inputs are still as its snapshot holds them
   * is told before each answer, as for any analysis; where they are not, it is what a refresh starts from.
   */
  private async restore(): Promise<void> {
    const since = Date.now();
    this.host.state({ state: "loading", stage: "intake", done: 0, total: 0, since });
    try {
      const found = await this.store!.read(this.keyOfStore());
      if (!found.value) {
        if (found.note !== undefined) this.tell({ restoredNote: found.note });
        return;
      }
      const { analysis, taken: stored, takenAt, stamp, revision, analyzedAt } = found.value;
      const taken: Taken = stored;
      // Changed just before the snapshot: the time can be the same after a change, the content tells.
      const racy = racyOf(taken.snapshot.stats, takenAt);
      if (racy.length > 0) {
        const own = new Map(analysis.read.files.map(f => [fromTop(analysis.project, f.path), f.hash]));
        for (const path of racy) {
          const hash = taken.hashes.get(path) ?? own.get(path);
          if (hash === undefined || hash !== hashOf(join(taken.top, path))) taken.snapshot.stats.set(path, "changed");
        }
      }
      const { related, project } = analysis;
      this.current = {
        state: "current", files: project.files.length, filesWithoutRelations: related.unrelated.length + related.slow.length, revision, analyzedAt,
        ms: Date.now() - since, memoryMb: Math.round(getHeapStatistics().used_heap_size / 2 ** 20), analyses: this.analyses,
      };
      this.known = { analysis, stamp, taken, takenAt, at: new Date(analyzedAt) };
      this.checkedAt = 0;
      this.savedChange = ++this.change;
      this.tell({ restored: true });
      this.watchInputs(this.known);
    } catch {
      // The entry is gone, or its folder cannot be read: the analysis that follows tells why.
    } finally {
      if (this.current) this.host.state(this.current);
    }
  }

  /** What is held changed: a full analysis is stored once the calls are answered, a refresh at most every SAVE_EVERY_MS. */
  private changed(how: "full" | "refresh"): void {
    if (!this.store || this.known?.stamp === undefined) return;
    this.change++;
    if (how === "full") {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      this.isSaveDue = true;
    } else if (!this.isSaveDue && !this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = undefined;
        this.isSaveDue = true;
        this.trySave();
      }, Math.max(0, this.savedAt + this.saveEveryMs - Date.now()));
    }
    this.trySave();
  }

  private trySave(): void {
    if (!this.isSaveDue || this.calls > 0 || this.running || this.saving || this.isClosed) return;
    this.isSaveDue = false;
    this.saving = this.save().finally(() => {
      this.saving = undefined;
      this.trySave();
    });
  }

  /** Writes what is held to the store; what cannot be written is told in server_info, never thrown. */
  private async save(): Promise<void> {
    const known = this.known, change = this.change, revision = this.current?.revision;
    if (!this.store || !known || known.stamp === undefined || revision === undefined || change === this.savedChange) return;
    let key: StoreKey;
    try {
      key = this.keyOfStore();
    } catch {
      return;
    }
    if (key.refused !== undefined) return;
    this.tell({ saving: true });
    const written = await this.store.write(key, {
      analysis: known.analysis, taken: known.taken, takenAt: known.takenAt, stamp: known.stamp, revision, analyzedAt: known.at.toISOString(),
    }).catch((e: unknown) => ({ note: `It was not stored: ${e instanceof Error ? e.message : String(e)}` }));
    // Tried once per change: what cannot be written now is not tried again until something changes.
    this.savedChange = change;
    this.savedAt = Date.now();
    this.tell({ saving: false, savedNote: written.note });
  }
}

/** Inputs whose time lies at most RACY_MS before the snapshot was taken, or after it. */
function racyOf(stats: Map<string, string>, takenAt: number): string[] {
  const racy: string[] = [];
  for (const [path, value] of stats) {
    const space = value.indexOf(" ");
    if (space > 0 && Number(value.slice(0, space)) >= takenAt - RACY_MS) racy.push(path);
  }
  return racy;
}

/** What `work` gives within `ms`, or undefined; the work goes on either way. */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(resolve, ms, undefined); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** What `work` gives, unless `signal` ends the wait first; the work goes on either way. */
function until<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Whether a file at `out` allows the answer unchanged: nothing there, an empty file, or a model of this revision and these
 * parts. The file is never needed; it only guards a caller whose word does not fit what lies there.
 */
function agrees(out: string, revision: string, parts: readonly string[]): boolean {
  const head = readHead(out);
  if (!head) return true;
  const theirs = head.source.parts;
  return head.source.revision === revision && Array.isArray(theirs) && theirs.length === parts.length && parts.every(p => theirs.includes(p));
}
