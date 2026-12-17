import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { VERSION } from "../src/version.ts";
import { answerOf, cleanEnvironment, elsewhere, errorOf, MAIN, oldClient, ROOT } from "./mcp.ts";
import { TempFolder } from "./temp.ts";

/**
 * The calls CodeCivitas makes to a provider, in its order and with the client it has (the SDK 1.32.2, named codecivitas
 * 0.2.3). CodeCivitas itself is not needed for it.
 */

const temp = new TempFolder();
afterAll(() => temp.remove());
const shop = join(temp.path, "shop");
cpSync(join(ROOT, "test", "fixtures", "shop"), shop, { recursive: true });

/** How CodeCivitas reads the parts a provider refused: up to "Known" or the end of the sentence. */
const UNKNOWN_PARTS_LIST = /unknown include value\(?s?\)?:\s*([^.]*?)\s*(?:\.\s|\.$|Known|$)/i;

test("--version says the version and nothing else, from any folder", () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, "--version"], { cwd: elsewhere(), env: cleanEnvironment(), encoding: "utf8" });
  expect([status, stdout, stderr]).toEqual([0, `${VERSION}\n`, ""]);
});

test("CodeCivitas starts the server in a folder of its own and makes its calls", async () => {
  const start = performance.now();
  const server = await oldClient([], { cwd: elsewhere() });
  // Before the first answer the server loads no project and no compiler.
  expect(performance.now() - start).toBeLessThan(10_000);
  try {
    const { client } = server;
    expect(client.getServerVersion()).toMatchObject({ name: "ecmascope", version: VERSION });

    // What the tool list tells: the name of the entry, whether unlessRevision is known, which parts there are.
    const { tools } = await client.listTools();
    const tool = tools.find(t => t.name === "export_model")!;
    const properties = tool.inputSchema.properties as Record<string, { items?: { enum?: string[] } }>;
    expect("sessionId" in properties && !("solution" in properties)).toBe(true);
    expect("unlessRevision" in properties).toBe(true);
    expect(properties.include?.items?.enum).toEqual(["members", "memberEdgesCompact", "notes", "summaries", "httpCalls"]);

    expect(answerOf(await client.callTool({ name: "server_info", arguments: {} }))).toMatchObject({ name: "ecmascope", version: VERSION, mappingVersion: expect.any(Number), sessions: [] });

    // A part this provider does not know: the call is refused with the names, and asked again without them.
    const exportTo = async (outputPath: string, include: string[], more: Record<string, unknown> = {}) => {
      const steps: number[] = [];
      const result = await client.callTool({ name: "export_model", arguments: { sessionId: shop, outputPath, include, ...more } }, undefined, {
        onprogress: p => steps.push(p.progress), resetTimeoutOnProgress: true, timeout: 600_000,
      });
      return { result, steps };
    };
    const wanted = ["members", "memberEdgesCompact", "usage", "notes"];
    const refused = errorOf((await exportTo(join(temp.path, "run-1", "shop.model.json"), wanted)).result);
    const named = (UNKNOWN_PARTS_LIST.exec(refused)?.[1] ?? "").split(/[,\s]+/);
    expect(named).toEqual(["usage"]);
    const include = wanted.filter(p => !named.includes(p));
    const first = join(temp.path, "run-1", "shop.model.json");
    const { result, steps } = await exportTo(first, include);
    const answer = answerOf(result);
    expect(steps.length).toBeGreaterThan(0);
    expect(answer).toMatchObject({ outputPath: first, schema: "codecivitas.model/0.1", parts: ["members", "memberEdgesCompact", "notes"], counts: { types: expect.any(Number), members: expect.any(Number) } });
    expect(JSON.parse(readFileSync(first, "utf8")).source.revision).toBe(answer.revision);

    // The next run, to a path of its own, with the revision of the file CodeCivitas keeps.
    const second = join(temp.path, "run-2", "shop.model.json");
    expect(answerOf((await exportTo(second, include, { unlessRevision: answer.revision })).result)).toEqual({
      outputPath: second, schema: "codecivitas.model/0.1", revision: answer.revision, unchanged: true, loaded: false,
    });
    expect(existsSync(second)).toBe(false);
  } finally {
    await server.close();
  }
  expect(server.stderr()).toBe("");
});
