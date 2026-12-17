import { basename, isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CACHE_MB } from "../limits.ts";
import { ALL_PARTS } from "../model/parts.ts";
import { checkOutput } from "../model/write.ts";
import { defaultFolder, Store } from "../session/store.ts";
import { exportInThread, type Stage } from "../session/thread.ts";
import { clean } from "../text.ts";
import { VERSION } from "../version.ts";
import { loadedBy, preloaded } from "./preload.ts";

const HELP = `ecmascope ${VERSION}

Usage: ecmascope export <folder | package.json | tsconfig.json> [options]
       ecmascope mcp [--answer-within <seconds>] [--no-watch] [cache options]
       ecmascope cache [clear] [--cache-dir <folder>]

Reads a TypeScript or JavaScript project and writes it as a model in the open
format codecivitas.model/0.1. Nothing of the project is run or installed.

mcp serves the same to an agent over MCP on stdin and stdout, with the tools
export_model and server_info. Start it as an installed command, not with npx.
With --answer-within, export_model answers after so many seconds at the latest:
then with how far the analysis is, which goes on for the next call.
A project that was asked about is watched: after a change it is analysed again
before the next question. --no-watch turns that off (for network drives); the
answers stay right, only the first one after a change takes longer.

A folder stands for everything in it, a package.json for its package or all
packages of its workspace, a tsconfig.json for the files it covers.

Options:
  --out <file.json>   where the model goes; default: <folder>.model.json in the
                      current folder. Only another model is ever replaced.
  --at <time>         the time written into the model (ISO 8601); default: now
  -h, --help          show this text
  -v, --version       show the version

What export and mcp analyse is kept in the cache folder of the user, so that an
unchanged project is ready in seconds the next time. It holds paths, names and
comment text of the projects, readable by this user only. cache shows the folder
and what it holds; cache clear deletes it.

Cache options, for export and mcp:
  --cache-dir <folder>  another folder for it, given as an absolute path; default:
                        ${defaultFolder()}
  --cache-mb <n>        how large it may grow; default: ${CACHE_MB}
  --no-cache            neither read nor keep anything there

The model says in its warnings what could not be read or found; they are shown
here as well. Ctrl+C stops the work and leaves an older model as it is.

Exit codes: 0 written, 1 failed, 2 wrong usage, 130 stopped.
`;

class UsageError extends Error {}

const stop = new AbortController();

async function main(args: string[]): Promise<void> {
  const { values, positionals } = parse(args);
  if (values.version) return void process.stdout.write(`${VERSION}\n`);
  if (values.help || args.length === 0) return void process.stdout.write(HELP);
  const [command, entry, ...rest] = positionals;
  if (command === "mcp") return mcp(positionals.slice(1), values);
  if (command === "cache") return cache(positionals.slice(1), values);
  if (command !== "export") throw new UsageError(`Unknown command: ${command ?? "none"}`);
  if (values["answer-within"] !== undefined) throw new UsageError("--answer-within is for mcp: export waits until the model is written.");
  if (values["no-watch"]) throw new UsageError("--no-watch is for mcp: export watches nothing.");
  if (entry === undefined || rest.length > 0) throw new UsageError("export takes exactly one folder, package.json or tsconfig.json.");
  const kept = cacheOf(values);
  const analyzedAt = values.at === undefined ? new Date() : new Date(values.at);
  if (Number.isNaN(analyzedAt.getTime())) throw new UsageError(`--at is not a time: ${values.at}`);

  const folder = basename(resolve(entry).replace(/[\\/](package|tsconfig[^\\/]*)\.json$/i, "")) || "ecmascope";
  // Asked before the work, so that a wrong place costs no time.
  const out = checkOutput(values.out ?? `${folder}.model.json`);
  for (const file of preloaded(process.env.NODE_OPTIONS ?? "", resolve(entry))) {
    process.stderr.write(`warning: NODE_OPTIONS has loaded ${clean(file)} of this project before EcmaScope could start. Was it started with npx? Then the .npmrc of the project can do that; an installed ecmascope is safe from it.\n`);
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  const isShown = process.stderr.isTTY;
  const { counts: { projects, types, members, edges, memberEdges }, warnings } = await exportInThread(
    entry, { out, include: ALL_PARTS, analyzedAt: analyzedAt.toISOString() },
    { signal: stop.signal, ...(isShown ? { onProgress: showProgress } : {}), ...(kept.enabled ? { cache: { folder: kept.folder, megabytes: kept.megabytes } } : {}) },
  );

  process.stdout.write(`${relative(process.cwd(), out) || out}: ${count(projects, "project")}, ${count(types, "type")}, ${count(members, "member")}, ${count(edges + memberEdges, "relation")}\n`);
  for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
}

async function mcp(rest: string[], values: ReturnType<typeof parse>["values"]): Promise<void> {
  if (rest.length > 0 || values.out !== undefined || values.at !== undefined) throw new UsageError("mcp takes no folder and no --out or --at: the agent names them in each call.");
  // A server knows no project yet: whatever NODE_OPTIONS loads can be one's.
  const warnings = loadedBy(process.env.NODE_OPTIONS ?? "").map(file => `NODE_OPTIONS has loaded ${clean(file)} before EcmaScope could start. Was it started with npx in the folder of a project? Then the .npmrc of the project can do that; an installed ecmascope is safe from it.`);
  const within = values["answer-within"];
  const seconds = within === undefined ? undefined : Number(within);
  if (seconds !== undefined && !(Number.isFinite(seconds) && seconds > 0)) throw new UsageError(`--answer-within takes a number of seconds above 0: ${within}`);
  const kept = cacheOf(values);
  // Loaded here only: the command export needs no MCP.
  const { serve } = await import("../mcp/server.ts");
  await serve({ warnings, cache: kept, watch: !values["no-watch"], ...(seconds === undefined ? {} : { answerWithinMs: seconds * 1000 }) });
}

async function cache(rest: string[], values: ReturnType<typeof parse>["values"]): Promise<void> {
  const [action, ...more] = rest;
  if (more.length > 0 || (action !== undefined && action !== "clear")) throw new UsageError(`cache takes nothing, or clear: ${[action, ...more].join(" ")}`);
  if (values.out !== undefined || values.at !== undefined || values["answer-within"] !== undefined || values["no-cache"] || values["no-watch"]) {
    throw new UsageError("cache takes --cache-dir and --cache-mb only.");
  }
  const { folder, megabytes } = cacheOf(values);
  const store = new Store({ folder, megabytes });
  if (action === "clear") return void process.stdout.write(`Deleted ${analyses(await store.clear())} from ${clean(folder)}\n`);
  const { files, bytes } = await store.contents();
  process.stdout.write(`${clean(folder)}\n${analyses(files)}, ${Math.round(bytes / 2 ** 20 * 10) / 10} MB of ${megabytes} MB\n`);
}

/** Where analyses are kept, as the options say; checked before any work. */
function cacheOf(values: ReturnType<typeof parse>["values"]): { folder: string; megabytes: number; enabled: boolean } {
  const folder = values["cache-dir"], mb = values["cache-mb"];
  if (folder !== undefined && !isAbsolute(folder)) throw new UsageError(`--cache-dir takes an absolute folder: ${folder}`);
  const megabytes = mb === undefined ? CACHE_MB : Number(mb);
  if (!(Number.isFinite(megabytes) && megabytes > 0)) throw new UsageError(`--cache-mb takes a number of megabytes above 0: ${mb}`);
  return { folder: folder === undefined ? defaultFolder() : resolve(folder), megabytes, enabled: !values["no-cache"] };
}

const analyses = (n: number) => `${n} stored ${n === 1 ? "analysis" : "analyses"}`;

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        out: { type: "string" }, at: { type: "string" }, "answer-within": { type: "string" },
        "cache-dir": { type: "string" }, "cache-mb": { type: "string" }, "no-cache": { type: "boolean" }, "no-watch": { type: "boolean" },
        help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

function count(n: number, what: string): string {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

function showProgress(done: number, total: number, stage: Stage): void {
  if (stage !== "read" && stage !== "relate") return;
  if (done % 50 === 0 || done === total) process.stderr.write(`\r${stage === "read" ? "Reading" : "Relating"} ${done} of ${total} files${done === total ? "\n" : ""}`);
}

main(process.argv.slice(2)).catch((e: unknown) => {
  if (stop.signal.aborted) {
    process.stderr.write("\necmascope: stopped, nothing was written.\n");
    return void (process.exitCode = 130);
  }
  // It can quote the project.
  const message = e instanceof Error ? e.message : String(e);
  process.stderr.write(`ecmascope: ${message.split("\n").map(clean).join("\n")}\n`);
  if (e instanceof UsageError) process.stderr.write("Run ecmascope --help to see how it is used.\n");
  process.exitCode = e instanceof UsageError ? 2 : 1;
});
