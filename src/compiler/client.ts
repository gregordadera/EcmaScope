import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { constants, devNull, getPriority, setPriority } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPILER_MEMORY_MB, COMPILER_SILENCE_MS } from "../limits.ts";
import { packLines, type ConfigFacts, type ConfigRequest, type FileFacts, type FileRelations, type Place, type ReadRequest, type ReadResult, type RelateRequest, type RelateResult, type Request, type Sent, type WorkerMessage } from "./facts.ts";

/** What a run cost the compiler process. */
export interface CompilerMeasures {
  /** The most memory one of its processes held. */
  peakMb: number;
  /** Each program that was answered: its files and how long it took. */
  programs: { files: number; ms: number }[];
  /** The longest time the compiler went without finishing a file while it related them. */
  longestSilenceMs: number;
  /** The same in processor time of the compiler, as the limit counts it (Silence). */
  longestSilenceCpuMs: number;
  /** With `lowPriority`: the priority its process got, as the system tells it; absent where it could not be set. */
  priority?: number;
}

export type Progress = (done: number, total: number, stage: "read" | "relate") => void;

export interface CompilerOptions {
  /** Absolute, with links resolved: the process can read nothing else of this machine. */
  boundary: string;
  signal?: AbortSignal;
  /** What the process may use. */
  memoryMb?: number;
  /** How much processor time the compiler may spend on relations without finishing a file (Silence). */
  silenceMs?: number;
  /** Another program in the place of ours, for tests of what happens when it fails. */
  worker?: string;
  /**
   * Below the normal priority of the system: for a refresh nobody asked for yet (konzept/08, B5). Where the system refuses,
   * it runs as it is.
   */
  lowPriority?: boolean;
}

class OutOfMemory extends Error {}
class TooSlow extends Error {}

/**
 * The compiler, in a process of its own; close it in the end. It answers one question after the other, and its answers
 * carry no name of the question: one asked while another is answered waits for it. Every question rejects when the process
 * fails or ends early, or when the signal stops it; what still waits then, and after `close`, is refused.
 */
export class Compiler {
  private readonly options: CompilerOptions & { memoryMb: number; silenceMs: number };
  private process: CompilerProcess;
  readonly measures: CompilerMeasures = { peakMb: 0, programs: [], longestSilenceMs: 0, longestSilenceCpuMs: 0 };
  /** Questions that wait for the one being answered. */
  private readonly waiting: { start: () => void; refuse: (reason: Error) => void }[] = [];
  private isBusy = false;
  /** Why no more questions are answered. */
  private refusal: Error | undefined;
  private readonly abort = () => this.refuseAll(this.options.signal!.reason as Error);

  constructor(options: CompilerOptions) {
    this.options = { memoryMb: COMPILER_MEMORY_MB, silenceMs: COMPILER_SILENCE_MS, ...options };
    this.process = this.start();
    options.signal?.addEventListener("abort", this.abort, { once: true });
  }

  /** Asks once every question before has its answer. */
  private inTurn<T>(ask: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.refusal) return reject(this.refusal);
      this.waiting.push({
        start: () => void ask().then(resolve, reject).finally(() => {
          this.isBusy = false;
          this.next();
        }),
        refuse: reject,
      });
      this.next();
    });
  }

  private next(): void {
    if (this.isBusy) return;
    const question = this.waiting.shift();
    if (!question) return;
    this.isBusy = true;
    question.start();
  }

  private refuseAll(reason: Error): void {
    this.refusal ??= reason;
    for (const question of this.waiting.splice(0)) question.refuse(this.refusal);
  }

  private readonly ended: Promise<void>[] = [];

  private start(): CompilerProcess {
    const started = new CompilerProcess(this.options, this.measures);
    this.ended.push(started.ended);
    return started;
  }

  read(request: Omit<ReadRequest, "type">, onProgress?: Progress): Promise<ReadResult> {
    return this.inTurn(() => this.readNow(request, onProgress));
  }

  configs(request: Omit<ConfigRequest, "type">): Promise<ConfigFacts> {
    return this.inTurn(() => this.configsNow(request));
  }

  /**
   * What is too much for the memory, or takes too long, costs its own relations, not the model. `answer`: the programs to
   * answer, ascending; all, without it.
   */
  relate(request: Omit<RelateRequest, "type" | "answer"> & { answer?: number[] }, onProgress?: Progress): Promise<RelateResult> {
    return this.inTurn(() => this.relateNow({ ...request, answer: request.answer ?? request.programs.map((_, i) => i) }, onProgress));
  }

  private async readNow(request: Omit<ReadRequest, "type">, onProgress?: Progress): Promise<ReadResult> {
    const files: FileFacts[] = [], skipped: ReadResult["skipped"] = [], minified: string[] = [];
    const compilerVersion = await this.process.ask({ type: "read", ...request }, message => {
      if (message.type === "file") files.push(message.facts);
      else if (message.type === "skipped") skipped.push({ path: message.path, reason: message.reason });
      else if (message.type === "minified") minified.push(message.path);
      onProgress?.(files.length + skipped.length + minified.length, request.files.length, "read");
    });
    return { files, skipped, minified, compilerVersion };
  }

  private async configsNow(request: Omit<ConfigRequest, "type">): Promise<ConfigFacts> {
    let facts: ConfigFacts | undefined;
    await this.process.ask({ type: "configs", ...request }, message => { if (message.type === "configs") facts = message.facts; });
    return facts!;
  }

  /** A process that runs out of memory or is too slow is replaced, and the programs it had not answered are asked again. */
  private async relateNow(request: Omit<RelateRequest, "type">, onProgress?: Progress): Promise<RelateResult> {
    const files = new Map<string, FileRelations>(), exported = new Map<string, Place[]>(), unrelated = new Set<string>(), slow = new Set<string>();
    const loaded = new Map<number, string[]>();
    // Each message brings its own copy of every path; programs load mostly the same files, so the lists share one string
    // per path (100 programs held 4 MB more without).
    const paths = new Map<string, string>();
    const once = (path: string) => {
      const known = paths.get(path);
      if (known !== undefined) return known;
      paths.set(path, path);
      return path;
    };
    const { programs } = request;
    const total = request.answer.reduce((sum, i) => sum + programs[i]!.files.length, 0);
    const isDone = (path: string) => files.has(path) || unrelated.has(path) || slow.has(path);
    const silence = { ms: this.options.silenceMs, measures: this.measures };
    let rest = request.answer;
    while (rest.length > 0) {
      try {
        await this.process.ask({ type: "relate", ...request, answer: rest, from: rest[0]! }, message => {
          if (message.type === "relations") files.set(message.facts.path, packLines(message.facts));
          else if (message.type === "exported") exported.set(message.path, message.places);
          else if (message.type === "unrelated") for (const path of message.paths) unrelated.add(path);
          else if (message.type === "loaded") loaded.set(message.program, message.files.map(once));
          else if (message.type === "timed") this.measures.programs.push({ files: message.files, ms: message.ms });
          onProgress?.(files.size + unrelated.size, total, "relate");
        }, silence);
        break;
      } catch (e) {
        if (!(e instanceof OutOfMemory || e instanceof TooSlow)) throw e;
        const failed = rest.find(i => !programs[i]!.files.every(isDone));
        if (failed === undefined) break;
        // A type that keeps the compiler busy does so in every process: the program is given up at once.
        if (e instanceof TooSlow) {
          for (const path of programs[failed]!.files) if (!isDone(path)) slow.add(path);
          rest = rest.filter(i => i > failed);
        }
        // After others it may have failed for what they left behind, so it gets a process of its own first.
        else if (failed !== rest[0]) rest = rest.filter(i => i >= failed);
        else {
          for (const path of programs[failed]!.files) if (!isDone(path)) unrelated.add(path);
          rest = rest.filter(i => i > failed);
        }
        this.process.close();
        if (rest.length > 0) this.process = this.start();
      }
    }
    return {
      files: [...files.values()], exported: [...exported].map(([entry, places]) => ({ entry, places })), unrelated: [...unrelated], slow: [...slow],
      loaded: [...loaded].sort(([a], [b]) => a - b).map(([program, paths]) => ({ program, files: paths })),
    };
  }

  /** Resolves once every process it started has ended, so that nothing holds the project's folder. */
  close(): Promise<void> {
    this.options.signal?.removeEventListener("abort", this.abort);
    this.refuseAll(new Error("The compiler process is closed."));
    this.process.close();
    return Promise.all(this.ended).then(() => undefined);
  }
}

class CompilerProcess {
  private readonly child: ChildProcess;
  private readonly memoryMb: number;
  private readonly signal: AbortSignal | undefined;
  private readonly abort: () => void;
  private waiting: { take: (message: WorkerMessage) => void; fail: (reason: Error) => void } | undefined;
  private failure: Error | undefined;
  private errors = "";
  private isOutOfMemory = false;
  /** The processor time its thread had used when it last told it. */
  private cpuMs: number | undefined;
  private readonly measures: CompilerMeasures;
  readonly ended: Promise<void>;

  constructor({ boundary, signal, memoryMb, worker: other, lowPriority }: CompilerOptions & { memoryMb: number }, measures: CompilerMeasures) {
    signal?.throwIfAborted();
    this.measures = measures;
    this.memoryMb = memoryMb;
    // The same file next to this one: .ts when run from source, .js when built. Named by the path behind its links: Node.js
    // looks behind them before the program starts, and a link outside what it may read (as /var on macOS) would stop it.
    const worker = realpathSync.native(other ?? fileURLToPath(new URL(`./worker${extname(import.meta.url)}`, import.meta.url)));
    this.child = fork(worker, [], {
      cwd: dirname(worker),
      env: workerEnvironment(),
      // No eval and no new Function in there: what the compiler and its mates are given is never run as code.
      execArgv: [`--max-old-space-size=${memoryMb}`, "--disallow-code-generation-from-strings", ...workerPermissions(boundary)],
      serialization: "advanced",
      // Our own standard output can be a protocol: nothing of the child may reach it.
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    if (lowPriority && this.child.pid !== undefined) {
      try {
        setPriority(this.child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
        measures.priority = getPriority(this.child.pid);
      } catch {
        // Not allowed here: it runs at the priority it has.
      }
    }
    this.child.stderr!.setEncoding("utf8").on("data", (s: string) => {
      const errors = this.errors + s;
      // Asked at once, not in the end: on macOS a list of native calls follows, longer than what we keep.
      this.isOutOfMemory ||= /heap out of memory|process out of memory|heap limit/i.test(errors);
      this.errors = errors.slice(-4000);
    });
    this.ended = new Promise(done => { this.child.once("exit", () => done()).once("error", () => done()); });
    this.child.on("message", (message: WorkerMessage) => this.waiting?.take(message));
    this.child.on("error", e => this.fail(e));
    // The last messages can arrive after the process has ended, but never after its channel is closed.
    let open = 2, end: { code: number | null; signal: string | null } = { code: null, signal: null };
    const closed = () => { if (--open === 0) this.fail(this.endedEarly(end)); };
    this.child.on("disconnect", closed);
    this.child.on("close", (code, by) => { end = { code, signal: by }; closed(); });

    this.signal = signal;
    this.abort = () => {
      this.fail(signal!.reason as Error);
      this.child.kill();
    };
    signal?.addEventListener("abort", this.abort, { once: true });
  }

  /** A question that is being answered rejects at once: a process told to end before its answer may end without a word. */
  close(): void {
    this.signal?.removeEventListener("abort", this.abort);
    this.fail(new Error("The compiler process is closed."));
    if (this.child.connected) this.child.disconnect();
  }

  /**
   * Sends a request, hands on each message of the answer and ends with the version of the compiler. With `silence`, a
   * process that spends that much of its time without finishing a file is stopped, and the answer rejects with TooSlow.
   */
  ask(request: Request, onMessage: (message: WorkerMessage) => void, silence?: { ms: number; measures: CompilerMeasures }): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      const watch = silence && new Silence(performance.now(), this.cpuMs);
      const timer = silence && setInterval(() => {
        if (watch!.spent(performance.now()) <= silence.ms) return;
        this.fail(new TooSlow(`The compiler spent more than ${silence.ms / 1000} s without finishing a file.`));
        this.child.kill();
      }, Math.min(1000, silence.ms / 4));
      const end = () => {
        clearInterval(timer);
        this.waiting = undefined;
      };
      this.waiting = {
        take: (message: Sent) => {
          if (message.cpuMs !== undefined) this.cpuMs = message.cpuMs;
          if (watch) {
            const now = performance.now(), isFile = message.type !== "alive";
            if (isFile) {
              silence!.measures.longestSilenceMs = Math.max(silence!.measures.longestSilenceMs, Math.round(now - watch.fileAt));
              silence!.measures.longestSilenceCpuMs = Math.max(silence!.measures.longestSilenceCpuMs, Math.round(watch.spent(now, message.cpuMs)));
            }
            watch.told(now, message.cpuMs, isFile);
          }
          if (message.type === "alive") return;
          if (message.type === "done") {
            end();
            this.measures.peakMb = Math.max(this.measures.peakMb, message.peakMb);
            resolve(message.compilerVersion);
          }
          else if (message.type === "failed") end(), reject(new Error(`The compiler process failed: ${message.message}`));
          else onMessage(message);
        },
        fail: reason => { end(); reject(reason); },
      };
      this.child.send(request, e => { if (e) this.fail(e); });
    });
  }

  private fail(reason: Error): void {
    this.failure ??= reason;
    this.waiting?.fail(this.failure);
  }

  private endedEarly({ code, signal }: { code: number | null; signal: string | null }): Error {
    // A system that runs out of memory kills.
    if (this.isOutOfMemory || signal === "SIGKILL") return new OutOfMemory(`The compiler process ran out of memory (${this.memoryMb} MB).`);
    return new Error(`The compiler process ended early (${signal ?? `exit code ${code ?? "none"}`}).${this.errors ? `\n${this.errors.trim()}` : ""}`);
  }
}

/** The share of a processor the compiler's thread had is measured over at least this time. */
const SHARE_MS = 1000;
/** A thread that got less than this share of a processor was not seen long enough to say: it counts with this share. */
const LEAST_SHARE = 0.1;

/**
 * How long the compiler has worked without finishing a file. Where it tells the processor time of its thread, that time
 * counts: on a busy machine the thread gets less of a processor, and the clock runs ahead of its work. Between two of its
 * messages the time is estimated from the share of a processor it had last, so that a compiler stuck in one call is
 * stopped too. A process that does not tell its time is measured by the clock.
 */
export class Silence {
  /** When the last file was finished, or the request sent. */
  fileAt: number;
  private fileCpu: number | undefined;
  private lastAt: number;
  private lastCpu: number | undefined;
  private shareAt: number;
  private shareCpu: number | undefined;
  private share = 1;

  /** `cpu`: what the process told last, before the request. */
  constructor(now: number, cpu: number | undefined) {
    this.fileAt = this.lastAt = this.shareAt = now;
    this.fileCpu = this.lastCpu = this.shareCpu = cpu;
  }

  told(now: number, cpu: number | undefined, isFile: boolean): void {
    if (cpu !== undefined) {
      // Until it told its time, the clock counted.
      this.fileCpu ??= cpu - (now - this.fileAt);
      if (this.shareCpu === undefined) [this.shareAt, this.shareCpu] = [now, cpu];
      else if (now - this.shareAt >= SHARE_MS) {
        this.share = Math.min(1, Math.max(LEAST_SHARE, (cpu - this.shareCpu) / (now - this.shareAt)));
        [this.shareAt, this.shareCpu] = [now, cpu];
      }
      [this.lastAt, this.lastCpu] = [now, cpu];
    }
    if (isFile) [this.fileAt, this.fileCpu] = [now, cpu];
  }

  /** `cpu`: what a message that arrives now tells. */
  spent(now: number, cpu?: number): number {
    if (this.fileCpu === undefined || this.lastCpu === undefined) return now - this.fileAt;
    if (cpu !== undefined) return cpu - this.fileCpu;
    return this.lastCpu - this.fileCpu + (now - this.lastAt) * this.share;
  }
}

/** Without NODE_OPTIONS and its kin: a project's .npmrc can use them to load its own code into every Node process. */
function workerEnvironment(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^NODE_/i.test(name)));
  // Set after the filter: the packages of Vue choose their code by it when they are loaded.
  return { ...env, NoDefaultCurrentDirectoryInExePath: "1", NODE_ENV: "production" };
}

/**
 * The packages the compiler process loads besides our own code: the compiler, the parser of Angular templates and the tools
 * for Vue files, the last two loaded only for a project that has such files. Each may be read in its own folder, the tools
 * for Vue also in the folders of what they load (`LOADED_WITH`); any other package there may not.
 */
export const MATES = ["typescript", "@angular/compiler", "@vue/language-core"] as const;

/** Mates whose dependencies are loaded with them, followed from the folder of the one that needs them. */
const LOADED_WITH = new Set<string>(["@vue/language-core"]);

/** Named as a dependency, never loaded: @babel/parser names @babel/types for its type declarations only. */
const NEVER_LOADED = new Set(["@babel/types"]);

/**
 * The switches of the process. Node.js refuses it writing through node:fs, starting programs and reading a path outside the
 * project, its mates and our own code. The code in here asks for nothing else. The permission model is a second line, not a
 * sandbox (SECURITY.md): among other things it follows links.
 *
 * What it does not cover has a switch of its own (seen with Node.js 24.16.0 and 26.15.1):
 * - node:sqlite opens any database and creates it (24): the process gets no such module.
 * - node:trace_events writes a trace file (24): it goes to the null device.
 * - v8.setHeapSnapshotNearHeapLimit writes a snapshot of the heap (24): to the null device too.
 * - v8.setFlagsFromString can make V8 write files (24 and 26): the flags are frozen, and such a call ends the process.
 * - A signal starts the debugger of a Node.js process (Linux and macOS): this one does not listen for it.
 * What starts the debugger of another process is taken from this one in lockdown.ts.
 */
export function workerPermissions(boundary: string): string[] {
  const own = realpathSync.native(join(import.meta.dirname, ".."));
  const readable = [boundary, own, ...MATES.flatMap(mate => readableFor(mate, own))];
  const closed = ["--no-experimental-sqlite", `--trace-event-file-pattern=${devNull}`, `--diagnostic-dir=${devNull}`, "--freeze-flags-after-init", "--disable-sigusr1"];
  return ["--permission", ...closed, ...[...new Set(readable)].map(path => `--allow-fs-read=${path}`)];
}

/** The folder of a mate, and the places where Node.js looks for it: package managers put it beside us, above us or behind a link. */
function readableFor(mate: (typeof MATES)[number], own: string): string[] {
  let entry: string;
  try {
    entry = fileURLToPath(import.meta.resolve(mate));
  } catch {
    // Not installed: whoever needs it is told so by the process.
    return [];
  }
  const folder = packageFolder(entry, mate);
  // To learn whether the system tells upper from lower case, the compiler looks for itself in the other case.
  const inOtherCase = mate === "typescript" ? [entry.replace(/[a-z]/gi, c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))] : [];
  const loaded = LOADED_WITH.has(mate) ? dependencies(folder) : [];
  return [folder, ...inOtherCase, ...lookups(own, mate), ...loaded.flatMap(([from, name, found]) => [found, ...lookups(from, name)])];
}

/**
 * The places where Node.js looks for a package needed from a folder: `node_modules` there and in each folder above, up to the
 * first that has it. Another copy further up is not loaded.
 */
function lookups(from: string, name: string): string[] {
  const places: string[] = [];
  for (let at = from; at !== dirname(at); at = dirname(at)) {
    const place = join(at, "node_modules", name);
    places.push(place, join(place, "package.json"));
    if (existsSync(join(place, "package.json"))) break;
  }
  return places;
}

/** The dependencies of a package and theirs, each found from the folder of the one that needs it: [that folder, name, its folder]. */
function dependencies(folder: string): [string, string, string][] {
  const found: [string, string, string][] = [];
  const seen = new Set([folder]);
  const open = [folder];
  while (open.length > 0) {
    const from = open.pop()!;
    const manifest = JSON.parse(readFileSync(join(from, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (NEVER_LOADED.has(name)) continue;
      // As Node.js looks for it: in `node_modules` of the folder that needs it, or of a folder above.
      const place = lookups(from, name).at(-2)!;
      if (!existsSync(join(place, "package.json"))) continue;
      // A package manager can put a link there: Node.js reads behind it, and looks for what it needs from there.
      const at = realpathSync.native(place);
      found.push([from, name, at]);
      if (!seen.has(at)) {
        seen.add(at);
        open.push(at);
      }
    }
  }
  return found;
}

/** The folder of the package `name` that holds `file`. */
function packageFolder(file: string, name: string): string {
  let folder = dirname(file);
  while (folder !== dirname(folder) && !isPackage(folder, name)) folder = dirname(folder);
  return folder;
}

function isPackage(folder: string, name: string): boolean {
  const manifest = join(folder, "package.json");
  try {
    return existsSync(manifest) && (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name === name;
  } catch {
    return false;
  }
}
