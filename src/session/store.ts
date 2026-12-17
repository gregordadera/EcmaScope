import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, utimes, type FileHandle } from "node:fs/promises";
import { freemem, homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deserialize, getHeapStatistics, serialize } from "node:v8";
import { gunzip, gzip } from "node:zlib";
import type { Analysis, Survey } from "../analysis.ts";
import { CACHE_DRAFT_MS, CACHE_UNUSED_MS, MAX_BYTES, MAX_FILES } from "../limits.ts";
import { MAPPING_VERSION } from "../model/build.ts";
import { clean } from "../text.ts";
import { VERSION } from "../version.ts";

/**
 * The store: what a session analysed, kept in the cache folder of the user, so that a server started anew has a project
 * ready in seconds instead of minutes (konzept/08, P1 to P8). It holds the analysis with the stamp and the snapshot of its
 * inputs, never a model: a model is made from the analysis, here as after any other analysis.
 *
 * A stored analysis is input like any other file: it is used only when everything about it holds, and any doubt sets it
 * aside. Whether it still fits the project as it is now, the session tells from the snapshot, as before any answer.
 *
 * One file per entry. Several servers share the folder without a lock: each writes a draft of its own and renames it into
 * place, and each checks what it reads.
 */

/** Raised whenever what is stored changes its form. */
export const STORE_FORMAT = 1;

/** The first bytes of every file of the store. */
const MAGIC = Buffer.from("ecmascope.store\n", "latin1");
/** Names of the files of the store, and of drafts: `<name>.<process>.<random>.draft`. */
const STORE_NAME = /^[0-9a-f]{32}$/;
const DRAFT_NAME = /^[0-9a-f]{32}\.\d+\.[0-9a-f]{8}\.draft$/;

/** Magic, format, length of the head, length of the body, SHA-256 of the head, SHA-256 of the body. */
const PREFIX = MAGIC.length + 4 + 4 + 8 + 32 + 32;
/** The head holds the snapshot: typescript, with 39,000 inputs, needs a few megabytes. */
export const MAX_HEAD_BYTES = 64 * 2 ** 20;

/** Level 3 packs vscode (520 MB) in 1.7 s instead of 4.7 s at the default 6, at 60 instead of 51 MB; unpacking takes as long. */
const PACK_LEVEL = 3;
/**
 * zlib works in pieces of 16 KB, and each piece goes once through the main thread: for vscode about 32,000 times, each
 * waiting under load (unpacking once took 24 s instead of 2). With pieces of 1 MB it is about 500 times.
 */
const PIECE = 2 ** 20;
const gzipPacked = promisify(gzip);
const gunzipPacked = promisify(gunzip);
const gzipped = (data: Buffer) => gzipPacked(data, { level: PACK_LEVEL, chunkSize: PIECE });
const gunzipped = (data: Buffer, most: number) => gunzipPacked(data, { maxOutputLength: most, chunkSize: PIECE });

/** The snapshot of the inputs (src/session/stamp.ts), as it is stored. */
export interface StoredSnapshot {
  walked: Survey;
  /** Path from the top: time and size, `dir` for a folder, `-` for nothing there. */
  stats: Map<string, string>;
}

/** What was taken of the inputs before an analysis (src/session/stamp.ts, Taken), as it is stored. */
export interface StoredTaken {
  top: string;
  snapshot: StoredSnapshot;
  /** Hashes of files whose content the compiler does not tell. */
  hashes: Map<string, string>;
  installs: string[];
  /** Always false here: without a known mark there is no stamp, and nothing is stored. */
  isUnmarked: boolean;
}

/** What is stored for an entry. */
export interface Saved {
  analysis: Analysis;
  taken: StoredTaken;
  /** When the snapshot was taken, in milliseconds since 1970: an input changed within its last 2 s is hashed when read. */
  takenAt: number;
  /** Without a stamp nothing is stored: then nothing tells whether what is installed changed. */
  stamp: string;
  revision: string;
  /** When the analysis ended. */
  analyzedAt: string;
}

/** The body: what the head does not hold. */
interface Body {
  analysis: Analysis;
  top: string;
  hashes: Map<string, string>;
  installs: string[];
}

/** The head of a file of the store, packed JSON: small, and read alone where the body is not needed (a revision to compare). */
export interface Head {
  /** What the name of the file was made from, in full: a different one is another EcmaScope's, or another entry's. */
  material: string[];
  stamp: string;
  revision: string;
  analyzedAt: string;
  savedAt: string;
  takenAt: number;
  snapshot: { walked: Survey; stats: [string, string][] };
  counts: Counts;
}

/** Lengths of the lists of the body, to tell a body of the wrong form. */
interface Counts {
  files: number;
  programs: number;
  packages: number;
  read: number;
  related: number;
}

/** Where the analysis of an entry is stored. */
export interface StoreKey {
  /** The name of the file: 32 hex characters. */
  name: string;
  material: string[];
  /** Why nothing of this entry is stored, if so. */
  refused?: string;
}

/**
 * What was found. Nothing, and no note: nothing was stored yet. `discarded`: what lay there was set aside and deleted;
 * the note says why.
 */
export type Found<T> = { value: T; note?: undefined; discarded?: undefined } | { value?: undefined; note?: string; discarded?: boolean };

/** What writing did. */
export type Stored = { bytes: number; note?: undefined } | { bytes?: undefined; note: string };

export interface StoreOptions {
  /** An absolute folder. */
  folder: string;
  /** How large all files of the store may be together. */
  megabytes: number;
  /** Bytes of memory free for the buffers of writing: for tests only. */
  freeMemory?: () => number;
}

/** Milliseconds of the stages of reading or writing, for measurements. */
export type Times = (ms: Record<string, number>) => void;

/** The cache folder of the user, by operating system (konzept/08, P2). */
export function defaultFolder(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (platform === "win32") return win32.join(env.LOCALAPPDATA && win32.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : win32.join(home, "AppData", "Local"), "ecmascope", "cache");
  if (platform === "darwin") return posix.join(home, "Library", "Caches", "ecmascope");
  const xdg = env.XDG_CACHE_HOME;
  return posix.join(xdg && posix.isAbsolute(xdg) ? xdg : posix.join(home, ".cache"), "ecmascope");
}

export class Store {
  readonly folder: string;
  readonly megabytes: number;
  private readonly freeMemory: () => number;

  constructor(options: StoreOptions) {
    if (!isAbsolute(options.folder)) throw new Error(`The cache folder has to be given as an absolute path: ${clean(options.folder)}`);
    if (!(options.megabytes > 0)) throw new Error(`The cache needs more than 0 megabytes: ${options.megabytes}`);
    this.folder = resolve(options.folder);
    this.megabytes = options.megabytes;
    this.freeMemory = options.freeMemory ?? freemem;
  }

  /**
   * The key of an entry: `entry` as the server names it (its real path), `top` the root of its repository. A cache folder
   * in the project, or one the project lies in, stores nothing of it: EcmaScope writes nothing into a project.
   */
  keyOf(entry: string, top: string): StoreKey {
    const material = materialOf(entry);
    const name = createHash("sha256").update(JSON.stringify(material)).digest("hex").slice(0, 32);
    const folder = realOf(this.folder), project = realOf(top);
    const where = isWithin(folder, project) ? "inside the project" : isWithin(project, folder) ? "around the project" : undefined;
    return where === undefined ? { name, material } : {
      name, material,
      refused: `The cache folder lies ${where}, so nothing of it is stored: EcmaScope writes nothing into a project but the model.`,
    };
  }

  /** The head alone, checked: for a revision to compare, without the body. */
  async readHead(key: StoreKey): Promise<Found<Head>> {
    if (key.refused !== undefined) return { note: key.refused };
    const file = this.fileOf(key);
    const opened = await this.openChecked(file);
    if (!("handle" in opened)) return opened;
    const { handle, headLength, headSum } = opened;
    let head: Buffer;
    try {
      head = await readExactly(handle, PREFIX, headLength);
    } catch (e) {
      return { note: unreadable(e) };
    } finally {
      await handle.close();
    }
    if (!(await sha256(head)).equals(headSum)) return this.discard(file, "its head does not match its checksum");
    const parsed = await headOf(head, key);
    if (typeof parsed === "string") return this.discard(file, parsed);
    return { value: parsed };
  }

  /** The whole of what is stored for `key`, checked (konzept/08, P5, points 1 to 5); a file that is used counts as used now. */
  async read(key: StoreKey, options: { onTimes?: Times } = {}): Promise<Found<Saved>> {
    if (key.refused !== undefined) return { note: key.refused };
    const file = this.fileOf(key), times: Record<string, number> = {};
    let lap = performance.now();
    const time = (stage: string) => {
      const now = performance.now();
      times[stage] = Math.round((now - lap) * 10) / 10;
      lap = now;
    };
    const opened = await this.openChecked(file);
    if (!("handle" in opened)) return opened;
    const { handle, headLength, bodyLength, headSum, bodySum } = opened;
    let all: Buffer;
    try {
      all = await readExactly(handle, 0, PREFIX + headLength + bodyLength);
    } catch (e) {
      return { note: unreadable(e) };
    } finally {
      await handle.close();
    }
    time("file");
    const head = all.subarray(PREFIX, PREFIX + headLength), body = all.subarray(PREFIX + headLength);
    const [headOk, bodyOk] = await Promise.all([sha256(head).then(s => s.equals(headSum)), sha256(body).then(s => s.equals(bodySum))]);
    if (!headOk) return this.discard(file, "its head does not match its checksum");
    if (!bodyOk) return this.discard(file, "its body does not match its checksum");
    time("sha");
    const parsed = await headOf(head, key);
    if (typeof parsed === "string") return this.discard(file, parsed);
    time("head");
    let value: unknown;
    try {
      const unpacked = await gunzipped(body, maxBodyBytes());
      time("gunzip");
      value = deserialize(unpacked);
      time("deserialize");
    } catch {
      return this.discard(file, "its body cannot be unpacked");
    }
    const problem = shapeProblem(value, parsed.counts);
    if (problem !== undefined) return this.discard(file, problem);
    // Used now: the oldest unused go first when the folder is tidied.
    const now = new Date();
    await utimes(file, now, now).catch(() => {});
    options.onTimes?.({ ...times, all: Object.values(times).reduce((a, b) => a + b, 0) });
    const { analysis, top, hashes, installs } = value as Body;
    const snapshot = { walked: parsed.snapshot.walked, stats: new Map(parsed.snapshot.stats) };
    return {
      value: { analysis, taken: { top, snapshot, hashes, installs, isUnmarked: false }, takenAt: parsed.takenAt, stamp: parsed.stamp, revision: parsed.revision, analyzedAt: parsed.analyzedAt },
    };
  }

  /**
   * Stores `saved` for `key`: into a draft of its own, onto the disk, then renamed into place. Only v8.serialize holds the
   * thread; packing, checksums and the file run beside it. What cannot be written is told, never thrown.
   */
  async write(key: StoreKey, saved: Saved, options: { onTimes?: Times } = {}): Promise<Stored> {
    if (key.refused !== undefined) return { note: key.refused };
    const times: Record<string, number> = {};
    let lap = performance.now();
    const time = (stage: string) => {
      const now = performance.now();
      times[stage] = Math.round((now - lap) * 10) / 10;
      lap = now;
    };
    // v8.serialize copies what the thread holds into one buffer, and gzip packs that into a second (vscode: 520 MB and 60 MB).
    const needed = getHeapStatistics().used_heap_size;
    if (this.freeMemory() < needed) return { note: `It was not stored: writing needs about ${mb(needed)} MB of memory, and less is free.` };
    const json = Buffer.from(JSON.stringify({
      material: key.material, stamp: saved.stamp, revision: saved.revision, analyzedAt: saved.analyzedAt, savedAt: new Date().toISOString(),
      takenAt: saved.takenAt, snapshot: { walked: saved.taken.snapshot.walked, stats: [...saved.taken.snapshot.stats] }, counts: countsOf(saved.analysis),
    } satisfies Head), "utf8");
    if (json.length > MAX_HEAD_BYTES) return { note: `It was not stored: its snapshot is larger than ${mb(MAX_HEAD_BYTES)} MB.` };
    // Packed as well: the snapshot of typescript takes 6.4 MB as JSON, 0.8 MB packed.
    const head = await gzipped(json);
    time("head");
    const { top, hashes, installs } = saved.taken;
    shareTargets(saved.analysis);
    time("share");
    let raw: Buffer | undefined = serialize({ analysis: saved.analysis, top, hashes, installs } satisfies Body);
    time("serialize");
    const body = await gzipped(raw);
    raw = undefined;
    time("gzip");
    const bytes = PREFIX + head.length + body.length;
    if (bytes > this.megabytes * 2 ** 20 / 2) return { note: `It was not stored: at ${mb(bytes)} MB it would take more than half of the cache (${this.megabytes} MB).` };
    const prefix = Buffer.alloc(PREFIX);
    MAGIC.copy(prefix, 0);
    prefix.writeUInt32BE(STORE_FORMAT, MAGIC.length);
    prefix.writeUInt32BE(head.length, MAGIC.length + 4);
    prefix.writeBigUInt64BE(BigInt(body.length), MAGIC.length + 8);
    const [headSum, bodySum] = await Promise.all([sha256(head), sha256(body)]);
    headSum.copy(prefix, MAGIC.length + 16);
    bodySum.copy(prefix, MAGIC.length + 48);
    time("sha");
    const draft = join(this.folder, `${key.name}.${process.pid}.${randomBytes(4).toString("hex")}.draft`);
    try {
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      const handle = await open(draft, "wx", 0o600);
      try {
        for (const part of [prefix, head, body]) await writeAll(handle, part);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (e) {
      await rm(draft, { force: true }).catch(() => {});
      return { note: `It was not stored: ${unreadable(e, "written")}` };
    }
    try {
      await rename(draft, this.fileOf(key));
    } catch (e) {
      // Another server wrote the same entry at that moment, or holds it: its file is as good as this one.
      await rm(draft, { force: true }).catch(() => {});
      return { note: `It was not stored: ${unreadable(e, "put into place")}` };
    }
    time("file");
    options.onTimes?.({ ...times, all: Object.values(times).reduce((a, b) => a + b, 0) });
    await this.tidy().catch(() => {});
    return { bytes };
  }

  /**
   * Tidies the folder (konzept/08, P7): stores nobody read for 30 days go, and drafts older than an hour; then the stores
   * used longest ago, until the rest fits the limit. Only files of the store are touched, told by name and first bytes.
   */
  async tidy(now = Date.now()): Promise<{ removed: number }> {
    let removed = 0;
    const kept: Own[] = [];
    for (const own of await this.own()) {
      const isOld = now - own.mtimeMs > (own.isDraft ? CACHE_DRAFT_MS : CACHE_UNUSED_MS);
      if (isOld) removed += await gone(own.path);
      else if (!own.isDraft) kept.push(own);
    }
    let bytes = kept.reduce((sum, own) => sum + own.size, 0);
    for (const own of kept.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (bytes <= this.megabytes * 2 ** 20) break;
      removed += await gone(own.path);
      bytes -= own.size;
    }
    return { removed };
  }

  /** How many analyses are stored, and their size together. */
  async contents(): Promise<{ files: number; bytes: number }> {
    const stores = (await this.own()).filter(own => !own.isDraft);
    return { files: stores.length, bytes: stores.reduce((sum, own) => sum + own.size, 0) };
  }

  /** Deletes every file of the store, drafts too; anything else in the folder stays. Gives how many analyses it deleted. */
  async clear(): Promise<number> {
    let deleted = 0;
    for (const own of await this.own()) {
      const isGone = await gone(own.path);
      if (!own.isDraft) deleted += isGone;
    }
    return deleted;
  }

  /** The files of the store in its folder: named as it names them, and beginning as its files begin. */
  private async own(): Promise<Own[]> {
    let names: string[];
    try {
      names = await readdir(this.folder);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    const found: Own[] = [];
    for (const name of names) {
      const isDraft = DRAFT_NAME.test(name);
      if (!isDraft && !STORE_NAME.test(name)) continue;
      const path = join(this.folder, name);
      try {
        const stats = await lstat(path);
        if (!stats.isFile() || stats.size < MAGIC.length) continue;
        const handle = await open(path, "r");
        try {
          if (!(await readExactly(handle, 0, MAGIC.length)).equals(MAGIC)) continue;
        } finally {
          await handle.close();
        }
        found.push({ path, size: stats.size, mtimeMs: stats.mtimeMs, isDraft });
      } catch {
        // Gone since, or held by another server: it is that one's to tidy.
      }
    }
    return found;
  }

  private fileOf(key: StoreKey): string {
    return join(this.folder, key.name);
  }

  /** The file opened, with its prefix checked against its size and the limits (P5, points 1 and 2). */
  private async openChecked(file: string): Promise<Found<never> | { handle: FileHandle; headLength: number; bodyLength: number; headSum: Buffer; bodySum: Buffer }> {
    try {
      // A link is not followed: the store makes none.
      if (!(await lstat(file)).isFile()) return this.discard(file, "it is not a file");
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? {} : { note: unreadable(e) };
    }
    let handle: FileHandle;
    try {
      handle = await open(file, "r");
    } catch (e) {
      // Being replaced by another server, or gone since: nothing to set aside.
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? {} : { note: unreadable(e) };
    }
    // The size of what was opened: another server can have put a new file in its place since.
    let size: number, prefix: Buffer;
    try {
      size = (await handle.stat()).size;
      if (size < PREFIX) {
        await handle.close();
        return this.discard(file, size === 0 ? "it is empty" : "it is shorter than its own prefix");
      }
      prefix = await readExactly(handle, 0, PREFIX);
    } catch (e) {
      await handle.close().catch(() => {});
      return { note: unreadable(e) };
    }
    const problem = prefixProblem(prefix, size);
    if (problem !== undefined) {
      await handle.close();
      return this.discard(file, problem);
    }
    return {
      handle, headLength: prefix.readUInt32BE(MAGIC.length + 4), bodyLength: Number(prefix.readBigUInt64BE(MAGIC.length + 8)),
      headSum: Buffer.from(prefix.subarray(MAGIC.length + 16, MAGIC.length + 48)), bodySum: Buffer.from(prefix.subarray(MAGIC.length + 48, PREFIX)),
    };
  }

  /**
   * Deletes what lies at `file`: any doubt about it means it is not used again. Never a folder: in a cache folder the user
   * chose, a folder that happens to have such a name is not the store's, and stays (it is then not used either).
   */
  private async discard(file: string, why: string): Promise<Found<never>> {
    await rm(file, { force: true }).catch(() => {});
    return { note: `The stored analysis was set aside, as ${why}; it is analysed anew.`, discarded: true };
  }
}

/** A file of the store in its folder. */
interface Own {
  path: string;
  size: number;
  mtimeMs: number;
  isDraft: boolean;
}

/** Deletes a file; 1 if it is gone. */
async function gone(path: string): Promise<number> {
  try {
    await rm(path, { force: true });
    return 1;
  } catch {
    return 0;
  }
}

/** Why the prefix does not fit the file, if so (P5, points 1 and 2). */
function prefixProblem(prefix: Buffer, size: number): string | undefined {
  if (!prefix.subarray(0, MAGIC.length).equals(MAGIC)) return "it is not a file of EcmaScope's store";
  const format = prefix.readUInt32BE(MAGIC.length);
  if (format !== STORE_FORMAT) return `it has format ${format}, not ${STORE_FORMAT}`;
  const headLength = prefix.readUInt32BE(MAGIC.length + 4), bodyLength = prefix.readBigUInt64BE(MAGIC.length + 8);
  if (headLength > MAX_HEAD_BYTES) return `its head is larger than ${mb(MAX_HEAD_BYTES)} MB`;
  if (bodyLength > BigInt(maxBodyBytes())) return "its body is larger than the memory of a project";
  const expected = BigInt(PREFIX + headLength) + bodyLength;
  if (expected > BigInt(size)) return "it is cut short";
  if (expected < BigInt(size)) return "it is longer than it says";
  return undefined;
}

/** The head, packed JSON, or why it is not one for `key` (P5, point 4). */
async function headOf(bytes: Buffer, key: StoreKey): Promise<Head | string> {
  let head: unknown;
  try {
    head = JSON.parse((await gunzipped(bytes, MAX_HEAD_BYTES)).toString("utf8"));
  } catch {
    return "its head cannot be read";
  }
  const h = head as Partial<Head>;
  if (!isObject(head) || !Array.isArray(h.material) || !h.material.every(m => typeof m === "string")) return "its head has the wrong form";
  if (JSON.stringify(h.material) !== JSON.stringify(key.material)) return "it was made for another entry or by another EcmaScope";
  const walked = h.snapshot?.walked as Partial<Survey> | undefined;
  const isStrings = (list: unknown) => Array.isArray(list) && list.every(x => typeof x === "string");
  if (![h.stamp, h.revision, h.analyzedAt, h.savedAt].every(x => typeof x === "string") || !Number.isFinite(h.takenAt)
    || !isObject(walked) || !(["sources", "settings", "packages", "templates"] as const).every(list => isStrings(walked[list]))
    || !Array.isArray(h.snapshot?.stats) || !h.snapshot.stats.every(p => Array.isArray(p) && p.length === 2 && isStrings(p))
    || !isObject(h.counts) || !Object.values(h.counts).every(n => Number.isSafeInteger(n))) return "its head has the wrong form";
  return head as unknown as Head;
}

/**
 * Relations that lead to the same place get one object for it: v8.serialize writes each further one as a reference
 * (vscode: 71 MB packed, 4.1 s to write and 4.0 s to read without; 59 MB, 3.5 s and 3.0 s with, of which 0.2 to 0.4 s
 * for sharing). Shared in place: a place is made by the compiler process and only read after that (src/model/edges.ts,
 * src/query/index.ts); nothing changes one or tells two apart by identity, and a shared one is equal to the one it
 * replaces.
 */
function shareTargets(analysis: Analysis): void {
  const byPath = new Map<string, Map<string, Place>>();
  for (const file of analysis.related.files) {
    for (const relation of file.relations) {
      const { path, key } = relation.to;
      let places = byPath.get(path);
      if (places === undefined) byPath.set(path, places = new Map());
      const place = places.get(key);
      if (place === undefined) places.set(key, relation.to);
      else if (place !== relation.to) relation.to = place;
    }
  }
}

type Place = Analysis["related"]["files"][number]["relations"][number]["to"];

function countsOf(analysis: Analysis): Counts {
  const { project, read, related } = analysis;
  return { files: project.files.length, programs: project.programs.length, packages: project.packages.length, read: read.files.length, related: related.files.length };
}

/** Why the body is not an analysis with the lengths its head names, if so (P5, point 5). */
function shapeProblem(value: unknown, counts: Counts): string | undefined {
  const wrong = "its body has the wrong form";
  if (!isObject(value) || !isObject((value as { analysis?: unknown }).analysis)) return wrong;
  const body = value as Partial<Body>;
  if (typeof body.top !== "string" || !(body.hashes instanceof Map) || !Array.isArray(body.installs) || !body.installs.every(i => typeof i === "string")) return wrong;
  const { project, read, related } = (value as { analysis: Partial<Analysis> }).analysis;
  if (!isObject(project) || !isObject(read) || !isObject(related)) return wrong;
  const lists = [project.files, project.programs, project.packages, read.files, read.skipped, read.minified, related.files, related.exported, related.unrelated, related.slow];
  if (!lists.every(Array.isArray) || typeof project.root !== "string" || typeof project.top !== "string" || typeof read.compilerVersion !== "string") return wrong;
  if (!isObject(project.missing) || !(project.missing.unsupported instanceof Map) || !isObject(project.inputs) || !isObject(project.inputs.walked)) return wrong;
  const found = countsOf({ project, read, related } as Analysis);
  if ((Object.keys(counts) as (keyof Counts)[]).some(k => found[k] !== counts[k]) || Object.keys(counts).length !== Object.keys(found).length) return "its body does not have the lengths its head names";
  return undefined;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** No body may be larger than the memory the thread may use: unpacked, it has to fit beside what the thread holds. */
function maxBodyBytes(): number {
  return getHeapStatistics().heap_size_limit;
}

/** Hashed beside the thread, not in it. */
async function sha256(bytes: Buffer): Promise<Buffer> {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes));
}

async function readExactly(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw Object.assign(new Error("the file ended early"), { code: "EOF" });
    done += bytesRead;
  }
  return buffer;
}

async function writeAll(handle: FileHandle, bytes: Buffer): Promise<void> {
  let done = 0;
  while (done < bytes.length) done += (await handle.write(bytes, done, bytes.length - done)).bytesWritten;
}

function unreadable(e: unknown, what = "read"): string {
  const code = (e as NodeJS.ErrnoException).code;
  return `the file of the store could not be ${what}${code === undefined ? "" : ` (${code})`}.`;
}

const mb = (bytes: number) => Math.round(bytes / 2 ** 20);

/**
 * What the name of a file is made from (konzept/08, P3): everything that changes what an analysis of the entry holds, or
 * whether this EcmaScope can read it. It never tells whether the analysis still fits the project: the snapshot tells that.
 */
function materialOf(entry: string): string[] {
  return [
    "store", String(STORE_FORMAT), "ecmascope", VERSION, "code", ownCode(), "mapping", String(MAPPING_VERSION), ...toolsOf(),
    "node", process.versions.node, "v8", process.versions.v8, "os", process.platform, process.arch,
    "limits", String(MAX_FILES), String(MAX_BYTES), "entry", entry,
  ];
}

let own: string | undefined;

/**
 * A hash over EcmaScope's own code, the files under src or dist: while it is developed every version is 0.0.0, and a
 * changed EcmaScope must not read what its predecessor stored. Made once.
 */
function ownCode(): string {
  if (own !== undefined) return own;
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const hash = createHash("sha256");
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).map(f => f.replaceAll("\\", "/")).sort()) {
    const path = join(root, file);
    if (statSync(path).isFile()) hash.update(`${file}\0`).update(readFileSync(path)).update("\0");
  }
  return (own = hash.digest("hex"));
}

/**
 * Every package EcmaScope depends on, with the version installed: the compiler and the parsers change what is read. Taken
 * from its own package.json, so that no list here has to follow it; one that is not there is named as missing.
 */
function toolsOf(): string[] {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  let names: string[];
  try {
    names = Object.keys((JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies?: Record<string, string> }).dependencies ?? {}).sort();
  } catch {
    names = [];
  }
  return names.map(name => `${name} ${versionOf(name) ?? "missing"}`);
}

function versionOf(name: string): string | undefined {
  let folder: string;
  try {
    folder = dirname(fileURLToPath(import.meta.resolve(name)));
  } catch {
    return undefined;
  }
  for (; ;) {
    try {
      const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { name?: string; version?: string };
      if (manifest.name === name) return manifest.version;
    } catch {
      // No package.json here: one further up.
    }
    const up = dirname(folder);
    if (up === folder) return undefined;
    folder = up;
  }
}

/** A real path, also of one that does not exist yet (then of what of it exists), in lower case where the system ignores case. */
function realOf(path: string): string {
  let existing = resolve(path), rest = "";
  for (; ;) {
    try {
      existing = realpathSync.native(existing);
      break;
    } catch {
      const up = dirname(existing);
      if (up === existing) break;
      rest = rest === "" ? basename(existing) : join(basename(existing), rest);
      existing = up;
    }
  }
  const real = rest === "" ? existing : join(existing, rest);
  return process.platform === "win32" || process.platform === "darwin" ? real.toLowerCase() : real;
}

/** Whether `inner` is `outer` or lies in it. */
function isWithin(inner: string, outer: string): boolean {
  const way = relative(outer, inner);
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}
