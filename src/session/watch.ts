import { existsSync, lstatSync, watch as watchFolder } from "node:fs";
import { join, posix } from "node:path";
import { isSource, isTemplate, notReadYet } from "../files.ts";

/**
 * The watcher of a project (konzept/08, B1 to B7). It is a hint, never the truth: it tells the session early that
 * something may have changed, so that the refresh runs before the next question comes. The look at the inputs before
 * every answer stays as it is: a watcher can lose events without a word (macOS, Linux) or report that it lost them
 * (Windows: an event without a name).
 *
 * Windows and macOS watch the root of the repository with one recursive watcher; elsewhere one watcher per folder with
 * inputs, and none in node_modules but the folders of the marks. Events are sifted here (B3), and acted on after a quiet
 * second (B4).
 */

/** One recursive watcher on the top, or one watcher per folder with inputs. */
export type WatchKind = "recursive" | "folders";

/** What the snapshot of the inputs tells the watcher: paths from the top, with forward slashes. */
export interface Watched {
  /** Every input of the snapshot: sources, settings, templates, node_modules folders, marks, lock files. */
  inputs: Iterable<string>;
  /** Folders taken for the output of a build: nothing in them counts. */
  outputs: readonly string[];
}

/** A watcher of one folder, as fs.watch gives it. */
export interface FolderWatcher {
  close(): void;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/** Starts watching a folder: what fs.watch does, or what a test puts in its place. `name` is undefined when the system lost events. */
export type Watch = (folder: string, recursive: boolean, listener: (name: string | undefined) => void) => FolderWatcher;

export interface WatchOptions {
  /** The root of the repository. */
  top: string;
  watched: Watched;
  /** Looks at the inputs and refreshes the analysis if they changed. Never two at a time. */
  onChange: () => Promise<void>;
  /** The watcher ended by itself, and why. */
  onEnd?: (note: string) => void;
  /** By default the way of the system: recursive on Windows and macOS. */
  kind?: WatchKind;
  /** Quiet after the last event that counts, before the inputs are looked at. */
  quietMs?: number;
  /** For tests: fs.watch, or what stands in for it. */
  watch?: Watch;
}

/** Calm after the last event: one save gives several events within milliseconds, a checkout many over seconds (B4). */
export const QUIET_MS = 1000;
/** So many events in a row, and the watcher looks whether the top is still there: a deleted top gives a storm (konzept/08, 2.4). */
const LOOK_EVERY = 50;
/** Settings whose change can change what is read, wherever they lie in a folder with inputs. */
const SETTINGS = /^(\.gitignore|package\.json|pnpm-workspace\.yaml|tsconfig.*\.json)$/i;
/** Codes of a system that allows no more watchers. */
const EXHAUSTED = new Set(["ENOSPC", "EMFILE"]);

export function defaultKind(platform: NodeJS.Platform = process.platform): WatchKind {
  return platform === "win32" || platform === "darwin" ? "recursive" : "folders";
}

const watchWithNode: Watch = (folder, recursive, listener) =>
  watchFolder(folder, { recursive, encoding: "utf8", persistent: true }, (_, name) => listener(name ?? undefined));

export class Watcher {
  readonly kind: WatchKind;
  private readonly top: string;
  private readonly onChange: () => Promise<void>;
  private readonly onEnd: ((note: string) => void) | undefined;
  private readonly quietMs: number;
  private readonly watch: Watch;
  private inputs = new Set<string>();
  private folders = new Set<string>();
  private outputs: readonly string[] = [];
  /** Folder from the top (`""` for the top) → its watcher. */
  private readonly open = new Map<string, FolderWatcher>();
  private timer: NodeJS.Timeout | undefined;
  /** A look whether the top is still there, after events that do not count. */
  private topTimer: NodeJS.Timeout | undefined;
  private isRunning = false;
  private isDue = false;
  private isEnded = false;
  /** Why it does not watch, once it ended by itself. */
  private ended: string | undefined;
  /** Events that reached the watcher: a storm stays small. */
  heard = 0;

  constructor(options: WatchOptions) {
    this.top = options.top;
    this.kind = options.kind ?? defaultKind();
    this.onChange = options.onChange;
    this.onEnd = options.onEnd;
    this.quietMs = options.quietMs ?? QUIET_MS;
    this.watch = options.watch ?? watchWithNode;
    this.update(options.watched);
  }

  /** Whether it watches; if not, `note` says why. */
  get watching(): boolean {
    return !this.isEnded;
  }

  get note(): string | undefined {
    return this.ended;
  }

  /** Takes the inputs of a new snapshot: after a refresh, new folders are watched and folders that lost their inputs are not. */
  update(watched: Watched): void {
    if (this.isEnded) return;
    this.inputs = new Set(watched.inputs);
    this.outputs = [...watched.outputs];
    this.folders = new Set([""]);
    for (const path of this.inputs) for (let folder = posix.dirname(path); folder !== "." && !this.folders.has(folder); folder = posix.dirname(folder)) this.folders.add(folder);
    const wanted = this.kind === "recursive" ? [""] : [...this.folders];
    for (const [folder, watcher] of this.open) {
      if (!wanted.includes(folder)) {
        watcher.close();
        this.open.delete(folder);
      }
    }
    for (const folder of wanted) {
      if (this.isEnded || this.open.has(folder)) continue;
      try {
        const watcher = this.watch(join(this.top, folder), this.kind === "recursive", name => this.notice(name, folder));
        watcher.on("error", e => this.end(noteOf(e)));
        this.open.set(folder, watcher);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // A folder of the snapshot that is not there (yet): its parent tells when it comes.
        if (folder !== "" && (code === "ENOENT" || code === "ENOTDIR")) continue;
        this.end(noteOf(e));
      }
    }
  }

  /**
   * An event, from the watcher of `folder`; without a name when the system lost events. Called by the watchers, and by
   * tests in their place.
   */
  notice(name: string | undefined, folder = ""): void {
    if (this.isEnded) return;
    this.heard++;
    const path = name === undefined ? undefined : posix.normalize(posix.join(folder, name.replaceAll("\\", "/"))).replace(/^\.$/, "");
    if ((path === undefined || path === "" || this.heard % LOOK_EVERY === 0) && !existsSync(this.top)) return this.end("The folder of the project is gone.");
    if (path !== undefined && !this.counts(path)) return this.lookAtTopLater();
    this.schedule();
  }

  /**
   * An event that does not count can be the last word of a top that is gone: on macOS a deleted tree can give a single
   * event that names no input. Once it is quiet, the watcher looks whether the top is still there; nothing is refreshed.
   */
  private lookAtTopLater(): void {
    if (this.topTimer !== undefined) return;
    this.topTimer = setTimeout(() => {
      this.topTimer = undefined;
      if (!this.isEnded && !existsSync(this.top)) this.end("The folder of the project is gone.");
    }, this.quietMs);
  }

  /** Stops watching. */
  close(): void {
    this.stop();
  }

  /** Whether an event on `path` can mean a changed input (B3). */
  counts(path: string): boolean {
    if (path === "" || this.inputs.has(path) || this.folders.has(path)) return true;
    const parts = path.split("/");
    // Nothing in node_modules counts but the marks, which are inputs; nothing in .git.
    if (parts.includes("node_modules") || parts.includes(".git")) return false;
    if (this.outputs.some(output => path === output || path.startsWith(`${output}/`))) return false;
    // A folder the walk leaves out has no inputs: what happens there does not count.
    if (!this.folders.has(parts.slice(0, -1).join("/"))) return false;
    const name = parts.at(-1)!;
    if (isSource(name) || isTemplate(name) || notReadYet(name) !== undefined || SETTINGS.test(name)) return true;
    // A folder that came: the system may name it alone, not the files it brought (konzept/08, 2.4).
    return lstatSync(join(this.top, path), { throwIfNoEntry: false })?.isDirectory() ?? false;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.fire(), this.quietMs);
  }

  private async fire(): Promise<void> {
    this.timer = undefined;
    if (this.isEnded) return;
    // One at a time: what came meanwhile is looked at once this one is done.
    if (this.isRunning) return void (this.isDue = true);
    if (!existsSync(this.top)) return this.end("The folder of the project is gone.");
    this.isRunning = true;
    try {
      await this.onChange();
    } catch {
      // The look before the next answer tells what went wrong.
    } finally {
      this.isRunning = false;
    }
    if (this.isDue && !this.isEnded) {
      this.isDue = false;
      if (this.timer === undefined) this.schedule();
    }
  }

  private end(note: string): void {
    if (this.isEnded) return;
    this.ended = note;
    this.stop();
    this.onEnd?.(note);
  }

  private stop(): void {
    this.isEnded = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.topTimer);
    this.topTimer = undefined;
    for (const watcher of this.open.values()) watcher.close();
    this.open.clear();
  }
}

function noteOf(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code;
  if (code !== undefined && EXHAUSTED.has(code)) return `The system allows no more watchers here (${code}): changes are found when a question comes.`;
  return `Watching failed${code === undefined ? "" : ` (${code})`}: changes are found when a question comes.`;
}
