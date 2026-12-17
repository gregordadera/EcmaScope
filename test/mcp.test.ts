import { expect, test } from "vitest";
import { checkArguments, ArgumentError } from "../src/mcp/arguments.ts";
import { INSTRUCTIONS, TOOLS } from "../src/mcp/tools.ts";
import { VERSION } from "../src/version.ts";
import { answerOf, bare, cleanEnvironment, errorOf, newClient, oldClient } from "./mcp.ts";

test("a client of either protocol calls server_info and reads the text for agents", async () => {
  for (const start of [oldClient, newClient]) {
    const { client, close } = await start();
    try {
      expect(client.getServerVersion()).toMatchObject({ name: "ecmascope", version: VERSION });
      expect(client.getInstructions()).toBe(INSTRUCTIONS);
      const info = answerOf(await client.callTool({ name: "server_info", arguments: {} }));
      expect(info).toMatchObject({ name: "ecmascope", version: VERSION, schema: "codecivitas.model/0.1", sessions: [], warnings: [] });
      expect(info.compiler).toBe("typescript 6.0.3");
      expect(info.mappingVersion).toBeTypeOf("number");
      expect(info.parts).toEqual(["members", "memberEdgesCompact", "notes", "summaries", "httpCalls"]);
      expect(info.limits).toMatchObject({ files: 50000, fileBytes: 2097152, compilerSilenceSeconds: 120, projects: 3, idleMinutes: 30 });
      expect(info.projects).toEqual({ items: [], count: 0, totalFound: 0, truncated: false });
      // No argument at all is the same as an empty object.
      expect(answerOf(await client.callTool({ name: "server_info" })).name).toBe("ecmascope");
    } finally {
      await close();
    }
  }
});

test("the tool list is flat and small", async () => {
  const { client, close } = await oldClient();
  try {
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name)).toEqual(TOOLS.map(t => t.name));
    const text = JSON.stringify(tools);
    expect(text).not.toMatch(/"(anyOf|oneOf|allOf|\$ref|\$defs)"|null/);
    // 4608 since A3: five tools, with room for a sentence more (planning session, 2026-12-17).
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4608);
    for (const t of tools) expect(t.description).toMatch(/^TypeScript\/JavaScript: /);
  } finally {
    await close();
  }
});

test("the text for agents says what matters in its first 512 characters", () => {
  expect(INSTRUCTIONS.length).toBeLessThanOrEqual(2048);
  const first = INSTRUCTIONS.slice(0, 512);
  for (const word of ["TypeScript", "never runs or installs", "absolute path", "export_model", "call again", "find_symbol", "find_usages", "describe_symbol", "up to 2 s old"]) expect(first).toContain(word);
});

test("arguments are checked by us, with a sentence that says what is allowed", async () => {
  const schema = {
    type: "object" as const,
    properties: {
      sessionId: { type: "string" as const, minLength: 1 as const, description: "Absolute path of the project." },
      include: { type: "array" as const, uniqueItems: true as const, items: { type: "string" as const, enum: ["members", "notes"] }, description: "Parts." },
    },
    required: ["sessionId"],
    additionalProperties: false as const,
  };
  const refusal = (args: Record<string, unknown> | undefined) => {
    try {
      checkArguments("export_model", schema, args);
    } catch (e) {
      expect(e).toBeInstanceOf(ArgumentError);
      return (e as Error).message;
    }
    throw new Error("accepted");
  };
  expect(refusal({ sessionId: "/a", solution: "/a" })).toBe("Unknown argument: solution. export_model takes sessionId, include.");
  expect(refusal({ x: 1, y: 2 })).toBe("Unknown arguments: x, y. export_model takes sessionId, include.");
  expect(refusal(undefined)).toBe("export_model needs sessionId: Absolute path of the project.");
  expect(refusal({ sessionId: 3 })).toBe("sessionId must be a string. Absolute path of the project.");
  expect(refusal({ sessionId: " " })).toBe("sessionId must not be empty. Absolute path of the project.");
  expect(refusal({ sessionId: "/a", include: "members" })).toBe("include must be a list of strings. Known: members, notes.");
  expect(refusal({ sessionId: "/a", include: ["members", "memberEdges", "usage", "usage"] })).toBe("Unknown include value(s): memberEdges, usage. Known: members, notes.");
  expect(checkArguments("export_model", schema, { sessionId: "/a", include: ["notes", "notes"] })).toEqual({ sessionId: "/a", include: ["notes"] });

  const { client, close } = await newClient();
  try {
    expect(errorOf(await client.callTool({ name: "server_info", arguments: { verbose: true } }))).toBe("Unknown argument: verbose. server_info takes no arguments.");
  } finally {
    await close();
  }
});

test("stdout carries the protocol only, and the server ends when its input closes", async () => {
  const child = bare();
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (s: string) => { stdout += s; });
  const ended = new Promise<number | null>(done => child.on("close", done));
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "server_info", arguments: {} } });
  send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } });
  while (!stdout.includes('"id":4')) await new Promise(done => setTimeout(done, 20));
  child.stdin.end();
  expect(await ended).toBe(0);
  const lines = stdout.trim().split("\n");
  expect(lines).toHaveLength(4);
  for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
  expect(JSON.parse(lines[3]!).error.message).toContain("Unknown tool: nope. EcmaScope has");
});

test("code that NODE_OPTIONS loads is named at the start and in server_info", async () => {
  const preload = `${cleanEnvironment().TEMP ?? "/tmp"}/ecmascope-nothing-${process.pid}.cjs`;
  const { writeFileSync, rmSync } = await import("node:fs");
  writeFileSync(preload, "");
  try {
    const { client, stderr, close } = await oldClient([], { env: cleanEnvironment({ NODE_OPTIONS: `--require "${preload.replaceAll("\\", "/")}"` }) });
    try {
      const { warnings } = answerOf(await client.callTool({ name: "server_info", arguments: {} })) as { warnings: string[] };
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^NODE_OPTIONS has loaded .*ecmascope-nothing-.* before EcmaScope could start/);
      expect(stderr()).toContain("ecmascope: warning: NODE_OPTIONS has loaded");
    } finally {
      await close();
    }
  } finally {
    rmSync(preload, { force: true });
  }
});
