import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client as NewClient } from "@modelcontextprotocol/client";
import { StdioClientTransport as NewTransport } from "@modelcontextprotocol/client/stdio";
import { Client as OldClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as OldTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const MAIN = join(ROOT, "src", "cli", "main.ts");

/** A folder that is not the project, as CodeCivitas starts the server: nothing may hang on the working folder. */
export const elsewhere = (): string => mkdtempSync(join(tmpdir(), "ecmascope-cwd-"));

/** The environment of a host that keeps NODE_OPTIONS away, as CodeCivitas does. */
export function cleanEnvironment(extra: Record<string, string> = {}): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/^NODE_OPTIONS$/i.test(e[0])));
  return { ...env, ...extra };
}

export interface Started {
  client: OldClient | NewClient;
  stderr: () => string;
  close: () => Promise<void>;
}

/** The server with another program in the place of the compiler, and optionally --answer-within: test/serving.ts. */
export const SERVING = join(ROOT, "test", "serving.ts");

/** Starts the server with its watcher; without it, tests start it with --no-watch, so that no refresh runs beside them. */
export const WATCH = "+watch";

/**
 * `ecmascope mcp` with `args`; without --cache-dir also with --no-cache: a test never writes into the cache folder of the user
 * who runs it. Without WATCH among `args` also with --no-watch.
 */
export function mcpArgs(args: string[]): string[] {
  const rest = args.filter(a => a !== WATCH);
  return [
    MAIN, "mcp", ...rest, ...(args.includes("--cache-dir") || args.includes("--no-cache") ? [] : ["--no-cache"]),
    ...(args.includes(WATCH) || args.includes("--no-watch") ? [] : ["--no-watch"]),
  ];
}

/** A client of the SDK 1.x, as CodeCivitas has it. `script` starts another server than `ecmascope mcp`, with `args`. */
export async function oldClient(args: string[] = [], options: { cwd?: string; env?: Record<string, string>; script?: string } = {}): Promise<Started & { client: OldClient }> {
  const command = options.script === undefined ? mcpArgs(args) : [options.script, ...args];
  const transport = new OldTransport({ command: process.execPath, args: command, cwd: options.cwd ?? elsewhere(), env: options.env ?? cleanEnvironment(), stderr: "pipe" });
  let errors = "";
  transport.stderr?.on("data", (s: Buffer) => { errors += s.toString(); });
  const client = new OldClient({ name: "codecivitas", version: "0.2.3" });
  await client.connect(transport);
  return { client, stderr: () => errors, close: () => client.close() };
}

/** A client of the SDK 2.x on the protocol of 2026-07-28. */
export async function newClient(args: string[] = [], options: { cwd?: string; env?: Record<string, string> } = {}): Promise<Started & { client: NewClient }> {
  const transport = new NewTransport({ command: process.execPath, args: mcpArgs(args), cwd: options.cwd ?? elsewhere(), env: options.env ?? cleanEnvironment(), stderr: "pipe" });
  let errors = "";
  transport.stderr?.on("data", (s: Buffer) => { errors += s.toString(); });
  const client = new NewClient({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(transport);
  return { client, stderr: () => errors, close: () => client.close() };
}

/** The one JSON object of a tool's answer. */
export function answerOf(result: unknown): Record<string, unknown> {
  const { content, isError } = result as { content: { type: string; text: string }[]; isError?: boolean };
  if (isError) throw new Error(`The tool failed: ${content[0]?.text}`);
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

/** The sentence of a tool's error. */
export function errorOf(result: unknown): string {
  const { content, isError } = result as { content: { type: string; text: string }[]; isError?: boolean };
  if (!isError) throw new Error(`The tool did not fail: ${content[0]?.text}`);
  return content[0]!.text;
}

/** The server as a bare process, to read what it writes. `script` starts another server than `ecmascope mcp`, with `args`. */
export function bare(args: string[] = [], env = cleanEnvironment(), script?: string): ChildProcessWithoutNullStreams {
  return spawn(process.execPath, script === undefined ? mcpArgs(args) : [script, ...args], { cwd: elsewhere(), env });
}
