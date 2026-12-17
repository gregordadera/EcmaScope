import { mkdirSync, realpathSync, statSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { isModel } from "./head.ts";
import type { ModelOfParts } from "./parts.ts";

/** A reason not to write to the place the caller named. */
export class OutputError extends Error {}

export interface OutputOptions {
  /** Folders that are missing are made when the model is written, as export_model promises; the command line does not. */
  createFolders?: boolean;
  /** Stops the writing between two pieces, and before the file takes its place: nothing is written then. */
  signal?: AbortSignal;
}

/**
 * Checks where a model is to go before any work is done. An agent chooses this path, and text of the analysed project
 * may have misled it: an existing file is only replaced when it is a model itself.
 */
export function checkOutput(path: string, options: OutputOptions = {}): string {
  const given = resolve(path);
  if (extname(given).toLowerCase() !== ".json") throw new OutputError(`The output must be a .json file: ${given}`);
  const folder = folderOf(dirname(given));
  if (folder === "other") throw new OutputError(`${dirname(given)} is not a folder.`);
  if (folder === "none" && !options.createFolders) throw new OutputError(`The folder ${dirname(given)} does not exist.`);
  const stats = statSync(given, { throwIfNoEntry: false });
  if (!stats) return given;
  // Behind a link stands the file that would be replaced.
  const file = realpathSync.native(given);
  // An empty file holds nothing to lose: a caller may have made it to reserve the name.
  if (!stats.isFile() || extname(file).toLowerCase() !== ".json" || stats.size > 0 && !isModel(file)) {
    throw new OutputError(`${given} exists and is not a model. It was not touched. Name another file.`);
  }
  return file;
}

/** What is at a folder's place: a folder, nothing up to some folder above, or something else. */
function folderOf(path: string): "folder" | "none" | "other" {
  const stats = statSync(path, { throwIfNoEntry: false });
  if (stats) return stats.isDirectory() ? "folder" : "other";
  return dirname(path) === path ? "other" : folderOf(dirname(path)) === "other" ? "other" : "none";
}

/**
 * Writes the model beside its place and moves it there, so that a reader never sees half a file. Stopped, it leaves the
 * place as it was and no draft beside it.
 */
export async function writeModel(path: string, model: ModelOfParts, options: OutputOptions = {}): Promise<void> {
  const file = checkOutput(path, options);
  if (options.createFolders) mkdirSync(dirname(file), { recursive: true });
  const draft = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  let isMine = false;
  try {
    const handle = await open(draft, "wx");
    isMine = true;
    try {
      for (const piece of inPieces(model)) {
        options.signal?.throwIfAborted();
        await handle.write(piece);
      }
    } finally {
      await handle.close();
    }
    options.signal?.throwIfAborted();
    await rename(draft, file);
  } catch (e) {
    if (isMine) await rm(draft, { force: true });
    throw e;
  }
}

/** The text of `JSON.stringify`, but never as a whole: the model of a large project is longer than a string can be. */
function* inPieces(model: ModelOfParts): Generator<string> {
  let text = "";
  for (const part of jsonOf(model)) {
    text += part;
    if (text.length < 1_000_000) continue;
    yield text;
    text = "";
  }
  yield `${text}\n`;
}

/** Lists piece by piece, also those one level below; everything else at once. */
function* jsonOf(value: object, isTop = true): Generator<string> {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) yield `${i === 0 ? "[" : ","}${JSON.stringify(value[i])}`;
    return yield value.length === 0 ? "[]" : "]";
  }
  let start = "{";
  for (const [key, item] of Object.entries(value)) {
    yield `${start}${JSON.stringify(key)}:`;
    if (Array.isArray(item) || isTop && typeof item === "object") yield* jsonOf(item, false);
    else yield JSON.stringify(item);
    start = ",";
  }
  yield "}";
}
