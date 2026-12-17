import { lstatSync, readFileSync } from "node:fs";
import { totalmem } from "node:os";

/** Longer source files, package.json, .gitignore and the like were written by a machine. */
export const MAX_BYTES = 2 * 1024 * 1024;
/** Declarations of packages can be longer. */
export const MAX_DECLARATION_BYTES = 16 * 1024 * 1024;
/** More source files than the largest projects have. */
export const MAX_FILES = 50_000;
/**
 * The lines kept of one relation: where one declaration names one thing more often, it is a table rather than places to look
 * at one by one, and its count tells how many there are.
 */
export const MAX_LINES = 20;
/**
 * How long a query waits for a state that is current: within it, the answer is from the new state; after it, from the one
 * before, marked stale, while the new one is made (konzept/07, 6.2). Well below the minute a client may give a call.
 */
export const QUERY_WAIT_MS = 20_000;
/**
 * How much processor time the compiler may spend on relations without finishing a file: its own thread's time, so that a
 * busy machine, which gives it less of a processor, does not stop a compiler that works (src/compiler/client.ts, Silence).
 * In 26 open-source projects, the TypeScript repository among them, the longest such pause took 43 seconds of the compiler's
 * time, and 66 seconds on a machine kept busy with twice as many processes as it has processors.
 */
export const COMPILER_SILENCE_MS = 120_000;

const MACHINE_MB = totalmem() / 2 ** 20;
/** The memory of the thread a project is analysed in: a quarter of the machine, within what large projects need. */
export const PROJECT_MEMORY_MB = Math.round(Math.min(8192, Math.max(2048, MACHINE_MB / 4)));
/** The memory of the compiler process: half of the machine, within what large projects need. */
export const COMPILER_MEMORY_MB = Math.round(Math.min(16384, Math.max(2048, MACHINE_MB / 2)));

/** At most so many outgoing HTTP calls are listed in a model; more than the largest projects have. */
export const MAX_HTTP_CALLS = 5000;

/** How many projects a server holds at a time: each may take a quarter of the machine, the compiler process half. */
export const MAX_PROJECTS = 3;
/** A project nobody asked about for so long is let go. */
export const IDLE_MS = 30 * 60_000;
/** For so long a project that ran out of memory gets that answer at once, instead of minutes of work to the same end. */
export const FAILURE_KEPT_MS = 10 * 60_000;
/** For so long after its inputs were found unchanged, an analysis counts as current for a query without a look at them; export_model always looks. */
export const FRESH_MS = 2000;

/** A file that says something about the project, such as its package.json. No link is followed. Throws when it cannot be read. */
export function readSetting(file: string): string {
  const stats = lstatSync(file);
  if (!stats.isFile()) throw new Error("it is not a file");
  if (stats.size > MAX_BYTES) throw new Error("it is larger than 2 MB");
  return readFileSync(file, "utf8");
}

/** How large the stored analyses in the cache folder of the user may grow together (--cache-mb). */
export const CACHE_MB = 1024;
/** A stored analysis nobody read for so long is deleted when the folder is tidied. */
export const CACHE_UNUSED_MS = 30 * 24 * 60 * 60_000;
/** A draft that old was left by a server that ended while it wrote. */
export const CACHE_DRAFT_MS = 60 * 60_000;
/** After a refresh, what the session holds is stored at most so often: a refresh after each save would write all day. */
export const SAVE_EVERY_MS = 5 * 60_000;
