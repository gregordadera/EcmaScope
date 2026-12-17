import { ProtocolError, ProtocolErrorCode, Server, type CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { isAbsolute } from "node:path";
import { about, DEFAULT_PARTS, type Part } from "../session/info.ts";
import { Sessions } from "../session/sessions.ts";
import { clean } from "../text.ts";
import { VERSION } from "../version.ts";
import { ArgumentError, checkArguments, type Arguments } from "./arguments.ts";
import { CallProgress } from "./progress.ts";
import { DESCRIBE_SYMBOL, EXPORT_MODEL, FIND_SYMBOL, FIND_USAGES, INSTRUCTIONS, PROJECT, SERVER_INFO, TOOLS, type ToolDefinition } from "./tools.ts";

export interface ServeOptions {
  /** What concerns the server itself, such as code that NODE_OPTIONS loaded before it: on stderr at the start and in server_info. */
  warnings: string[];
  /** Without it a call waits for its answer as long as the work takes; with it, export_model says how far it is. */
  answerWithinMs?: number;
  /** Another program in the place of the compiler's: for tests only. */
  worker?: string;
  /** Where analyses are kept between servers (src/session/store.ts); `enabled: false` keeps none. */
  cache?: { folder: string; megabytes: number; enabled: boolean };
  /** Whether loaded projects are watched, so that they are fresh before the next question; false with --no-watch. */
  watch?: boolean;
}

/** What a call brings besides its arguments. */
interface Call {
  /** The host cancelled the call. */
  signal: AbortSignal;
  /** Where its progress goes, when the host asked for it. */
  progress: CallProgress | undefined;
}

/** What a tool does with checked arguments: an object for the answer, or an error that says what to do next. */
type Handler = (args: Arguments, call: Call) => Promise<object> | object;

/** The answer of a call that took longer than the server may wait. */
class StillAnalysing extends Error {}

/**
 * Serves MCP over stdin and stdout, in the protocol of 2025 and in that of 2026-07-28 alike. Everything that lives longer
 * than a connection lives here, outside the factory: the SDK calls it once per connection and once more for a probe it
 * throws away. Resolves once the input is closed and all is ended.
 */
export function serve(options: ServeOptions): Promise<void> {
  for (const warning of options.warnings) process.stderr.write(`ecmascope: warning: ${warning}\n`);
  const sessions = new Sessions({
    ...(options.worker === undefined ? {} : { worker: options.worker }),
    ...(options.cache?.enabled ? { cache: { folder: options.cache.folder, megabytes: options.cache.megabytes } } : {}),
    ...(options.watch === undefined ? {} : { watch: options.watch ? {} : false as const }),
  });
  const handlers = new Map<string, Handler>([
    [EXPORT_MODEL.name, async (args, call) => {
      const sessionId = args.sessionId as string, outputPath = args.outputPath as string;
      // The server guesses no working folder: it is not the project's.
      if (!isAbsolute(sessionId)) throw new Error("sessionId must be an absolute path: of a folder, a package.json or a tsconfig.json.");
      if (!isAbsolute(outputPath)) throw new Error(`outputPath must be an absolute path of a .json file: ${outputPath}`);
      const include = (args.include as Part[] | undefined) ?? DEFAULT_PARTS;
      const unlessRevision = args.unlessRevision as string | undefined;
      const progress = call.progress ?? new CallProgress(() => {}, Date.now, 0);
      const exported = await withDeadline(options.answerWithinMs, call.signal, progress, signal => sessions.export(
        sessionId, { out: outputPath, include, createFolders: true, ...(unlessRevision === undefined ? {} : { unlessRevision }) },
        { signal, onProgress: (done, total, stage) => progress.take(done, total, stage) },
      ));
      const { schema } = about();
      if ("unchanged" in exported) {
        const { revision, parts, loaded } = exported;
        return { outputPath, schema, revision, ...(parts === undefined ? {} : { parts }), unchanged: true, loaded };
      }
      const { revision, parts, counts, warnings } = exported;
      progress.take(0, 0, "written");
      return { outputPath, schema, revision, parts, counts, warnings };
    }],
    [FIND_SYMBOL.name, (args, call) => sessions.query(projectOf(args), {
      tool: "find_symbol", symbol: args.symbol as string,
      ...(args.kind === undefined ? {} : { kind: args.kind as "type" | "member" }), ...(args.limit === undefined ? {} : { limit: args.limit as number }),
    }, { signal: call.signal })],
    [FIND_USAGES.name, (args, call) => sessions.query(projectOf(args), {
      tool: "find_usages", symbol: args.symbol as string, ...(args.limit === undefined ? {} : { limit: args.limit as number }),
    }, { signal: call.signal })],
    [DESCRIBE_SYMBOL.name, (args, call) => sessions.query(projectOf(args), { tool: "describe_symbol", symbol: args.symbol as string }, { signal: call.signal })],
    [SERVER_INFO.name, () => ({
      name: "ecmascope", version: VERSION, ...about(), node: process.versions.node,
      ...(options.cache ? { cache: { ...options.cache } } : {}), sessions: sessions.loaded, projects: list(sessions.items()),
      warnings: options.warnings,
    })],
  ]);
  const handle = serveStdio(() => serverFor(TOOLS, handlers), { legacy: "serve", onerror: e => process.stderr.write(`ecmascope: ${clean(e.message)}\n`) });
  return new Promise(done => {
    let isEnded = false;
    const end = () => {
      if (isEnded) return;
      isEnded = true;
      // The threads and their compiler processes end with the server: nothing holds a project's folder after it.
      void Promise.allSettled([handle.close(), sessions.close()]).then(() => done());
    };
    process.stdin.once("end", end).once("close", end);
  });
}

/** The project a query names: an absolute path, or none when one project is loaded. */
function projectOf(args: Arguments): string | undefined {
  const sessionId = args[PROJECT] as string | undefined;
  if (sessionId !== undefined && !isAbsolute(sessionId)) throw new Error(`${PROJECT} must be an absolute path: of a folder, a package.json or a tsconfig.json.`);
  return sessionId;
}

/** The low layer of the SDK: the tool list is sent as written here, and the arguments are checked by us. */
function serverFor(tools: ToolDefinition[], handlers: Map<string, Handler>): Server {
  const server = new Server({ name: "ecmascope", version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler("tools/list", () => ({ tools: tools.map(t => ({ ...t })) }));
  server.setRequestHandler("tools/call", async (request, ctx) => {
    const { name, arguments: given } = request.params;
    const tool = tools.find(t => t.name === name);
    const handler = handlers.get(name);
    if (!tool || !handler) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${clean(name)}. EcmaScope has ${tools.map(t => t.name).join(", ")}.`);
    let result: CallToolResult;
    const token = ctx.mcpReq._meta?.progressToken;
    // Only a call that waits for work has something to tell: server_info answers at once.
    const progress = token === undefined || name !== EXPORT_MODEL.name ? undefined : new CallProgress(step => {
      void ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken: token, ...step } }).catch(() => {});
    });
    try {
      const answer = await handler(checkArguments(name, tool.inputSchema, given as Record<string, unknown> | undefined), { signal: ctx.mcpReq.signal, progress });
      result = { content: [{ type: "text", text: JSON.stringify(answer) }] };
    } catch (e) {
      // Errors can quote the project.
      const message = e instanceof ArgumentError || e instanceof Error ? e.message : String(e);
      result = { content: [{ type: "text", text: message.split("\n").map(clean).join("\n") }], isError: true };
    } finally {
      progress?.close();
    }
    return server.projectCallToolResult(result, undefined);
  });
  return server;
}

/**
 * Runs `work` until the host cancels or, with a deadline, until it passes. Then the work is told to stop, and a call cut
 * off by the deadline answers how far the analysis is: it goes on in the server. Once its file is being written, a call
 * is let finish.
 */
async function withDeadline<T>(ms: number | undefined, cancelled: AbortSignal, progress: CallProgress, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (ms === undefined) return work(cancelled);
  const start = performance.now(), deadline = new AbortController();
  const timer = setTimeout(function check() {
    if (progress.latest?.stage === "write") return;
    deadline.abort(new StillAnalysing(progress.stillAnalysing(Math.round((performance.now() - start) / 1000))));
  }, ms);
  try {
    return await work(AbortSignal.any([cancelled, deadline.signal]));
  } finally {
    clearTimeout(timer);
  }
}

/** A list in the form AICB answers with. */
export function list<T>(items: T[], totalFound = items.length): { items: T[]; count: number; totalFound: number; truncated: boolean } {
  return { items, count: items.length, totalFound, truncated: totalFound > items.length };
}
