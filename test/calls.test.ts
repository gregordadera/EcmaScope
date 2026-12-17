import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, test } from "vitest";
import { ALIVE_MS } from "../src/mcp/progress.ts";
import { Sessions } from "../src/session/sessions.ts";
import type { Written } from "../src/session/thread.ts";
import { answerOf, bare, errorOf, oldClient, ROOT, SERVING } from "./mcp.ts";
import { TempFolder } from "./temp.ts";

/**
 * What happens while a call waits: progress, cancelling, a deadline, two calls at once, and the end of the server. The
 * compiler process is our own, but it relates nothing until the test opens a gate, and then takes its time per file.
 */

const temp = new TempFolder();
afterAll(() => temp.remove());
const outFolder = join(temp.path, "out");
mkdirSync(outFolder);
const out = (name: string) => join(outFolder, `${name}.model.json`);

const REAL = pathToFileURL(join(ROOT, "src", "compiler", "worker.ts")).href;
/** Our worker, but the relations of each file after the first wait for the file `open` beside it, then `pause` milliseconds more. */
const gate = (pause: number) => `
  import { existsSync } from "node:fs";
  const open = new URL("./open", import.meta.url);
  const send = process.send.bind(process);
  let held = Promise.resolve(), files = 0;
  process.send = (message, ...rest) => {
    if (message?.type !== "relations" || files++ === 0) return send(message, ...rest);
    held = held.then(async () => {
      while (!existsSync(open)) await new Promise(go => setTimeout(go, 20));
      await new Promise(go => setTimeout(go, ${pause}));
      send(message, ...rest);
    });
    return true;
  };
  await import(${JSON.stringify(REAL)});
`;

interface Gated {
  folder: string;
  worker: string;
  open: () => void;
}

/** A copy of the shop with a gated compiler. */
function gated(name: string, pause = 0): Gated {
  const folder = join(temp.path, name);
  cpSync(join(ROOT, "test", "fixtures", "shop"), folder, { recursive: true });
  writeFileSync(join(folder, "gate.mjs"), gate(pause));
  const real = realpathSync.native(folder);
  return { folder, worker: join(real, "gate.mjs"), open: () => writeFileSync(join(real, "open"), "") };
}

/** What an earlier export left: a model, as far as the head says. */
const EARLIER = `{"schema":"codecivitas.model/0.1","source":{"revision":"earlier"},"projects":[]}\n`;

async function until(isThere: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await isThere())) {
    if (Date.now() > end) throw new Error(`Waited in vain: ${what}`);
    await new Promise(go => setTimeout(go, 25));
  }
}

test("two calls for one project at once share one analysis, and two calls on one file both answer with a whole file", async () => {
  const g = gated("shared");
  const sessions = new Sessions({ worker: g.worker });
  try {
    const calls = [
      sessions.export(g.folder, { out: out("shared-a"), include: [] }),
      sessions.export(g.folder, { out: out("shared-b"), include: ["members"] }),
      sessions.export(g.folder, { out: out("shared-same"), include: [] }),
      sessions.export(g.folder, { out: out("shared-same"), include: ["members", "notes"] }),
    ];
    // The relations are held back: every call waits for the one analysis.
    await new Promise(go => setTimeout(go, 500));
    g.open();
    const answers = await Promise.all(calls) as Written[];
    expect(new Set(answers.map(a => a.revision)).size).toBe(1);
    expect(sessions.items()).toMatchObject([{ state: "current", analyses: 1 }]);
    const same = JSON.parse(readFileSync(out("shared-same"), "utf8"));
    expect(same.source.revision).toBe(answers[0]!.revision);
    expect([["members"], ["members", "notes"]]).toContainEqual(same.source.parts);
    expect(readdirSync(outFolder).filter(f => f.startsWith(".")), "no draft is left").toEqual([]);
  } finally {
    await sessions.close();
  }
});

test("progress rises over the whole call, at most once a second, and ends at its total", async () => {
  const g = gated("progress", 400);
  g.open();
  const server = await oldClient([g.worker], { script: SERVING });
  try {
    const steps: { progress: number; total?: number | undefined; message?: string | undefined; at: number }[] = [];
    const result = await server.client.callTool({ name: "export_model", arguments: { sessionId: g.folder, outputPath: out("progress") } }, undefined, {
      onprogress: p => steps.push({ ...p, at: performance.now() }),
    });
    answerOf(result);
    expect(steps.length).toBeGreaterThanOrEqual(3);
    for (const [i, step] of steps.entries()) {
      expect(step.message).toMatch(/^((Reading|Relating) \d+ of \d+ files|Writing|Waiting for another analysis|Looking at the project's files)( \(working, \d+ s since the last step\))?$|^Written$/);
      if (i === 0) continue;
      expect(step.progress).toBeGreaterThan(steps[i - 1]!.progress);
      if (!/^Writ/.test(step.message!)) expect(step.at - steps[i - 1]!.at).toBeGreaterThanOrEqual(990);
    }
    const last = steps.at(-1)!;
    expect([steps.at(-2)!.message, last.message, last.progress]).toEqual(["Writing", "Written", last.total]);
  } finally {
    await server.close();
  }
});

test("a call is never silent for long: while no file is done, it says so every few seconds", async () => {
  const g = gated("alive");
  const server = await oldClient([g.worker], { script: SERVING });
  try {
    const steps: { progress: number; message?: string | undefined; at: number }[] = [];
    const start = performance.now();
    const call = server.client.callTool({ name: "export_model", arguments: { sessionId: g.folder, outputPath: out("alive") } }, undefined, {
      onprogress: p => steps.push({ ...p, at: performance.now() }),
    });
    const info = async () => answerOf(await server.client.callTool({ name: "server_info", arguments: {} }));
    await until(async () => JSON.stringify(await info()).includes(`"stage":"relate"`), "the compiler relates", 60_000);
    // The first file is related, the next is held back: two signs of life, then it goes on.
    await new Promise(go => setTimeout(go, 2 * ALIVE_MS + 1000));
    g.open();
    answerOf(await call);
    const alive = steps.filter(s => s.message?.includes("since the last step"));
    expect(alive.length).toBeGreaterThanOrEqual(2);
    expect(alive.some(s => /^Relating 1 of \d+ files \(working, \d+ s/.test(s.message!))).toBe(true);
    const at = [start, ...steps.map(s => s.at)];
    expect(Math.max(...at.slice(1).map((t, i) => t - at[i]!))).toBeLessThan(ALIVE_MS + 2500);
  } finally {
    await server.close();
  }
}, 60_000);

test("a cancelled call writes nothing and leaves no draft; the analysis goes on, and the next call finds it", async () => {
  const g = gated("cancelled");
  writeFileSync(out("cancelled"), EARLIER);
  const server = await oldClient([g.worker], { script: SERVING });
  const info = async () => answerOf(await server.client.callTool({ name: "server_info", arguments: {} }));
  try {
    const stop = new AbortController();
    const call = server.client.callTool({ name: "export_model", arguments: { sessionId: g.folder, outputPath: out("cancelled") } }, undefined, { signal: stop.signal });
    void call.catch(() => {});
    await until(async () => JSON.stringify(await info()).includes(`"stage":"relate"`), "the compiler relates");
    // server_info is answered at once while an export waits.
    const start = performance.now();
    expect((await info()).sessions).toEqual([g.folder]);
    expect(performance.now() - start).toBeLessThan(1000);

    stop.abort();
    await expect(call).rejects.toThrow();
    await new Promise(go => setTimeout(go, 300));
    g.open();
    await until(async () => JSON.stringify(await info()).includes(`"state":"current"`), "the analysis ends");
    expect(readFileSync(out("cancelled"), "utf8")).toBe(EARLIER);
    expect(readdirSync(outFolder).filter(f => f.startsWith(".")), "no draft is left").toEqual([]);

    const answer = answerOf(await server.client.callTool({ name: "export_model", arguments: { sessionId: g.folder, outputPath: out("cancelled") } }));
    expect(JSON.parse(readFileSync(out("cancelled"), "utf8")).source.revision).toBe(answer.revision);
    expect((await info()).projects).toMatchObject({ items: [{ state: "current", analyses: 1 }] });
  } finally {
    await server.close();
  }
});

test("with --answer-within the call says in time how far the analysis is, and the next call gets the model", async () => {
  const g = gated("within");
  const server = await oldClient([g.worker, "1"], { script: SERVING });
  const call = (name: string) => server.client.callTool({ name: "export_model", arguments: { sessionId: g.folder, outputPath: out(name) } });
  try {
    const start = performance.now();
    expect(errorOf(await call("within"))).toMatch(/^Still analysing(: \d+ of \d+ files (read|related)|: it waits for the analysis of another project)? after 1 s\. The analysis goes on\. Call export_model again with the same arguments\.$/);
    expect(performance.now() - start).toBeLessThan(5000);
    expect(existsSync(out("within"))).toBe(false);
    g.open();
    const info = async () => JSON.stringify(answerOf(await server.client.callTool({ name: "server_info", arguments: {} })));
    await until(async () => (await info()).includes(`"state":"current"`), "the analysis ends");
    expect(answerOf(await call("within")).counts).toMatchObject({ types: expect.any(Number) });
  } finally {
    await server.close();
  }
});

test("when its input closes, the server ends, and with it the compiler: nothing holds the project's folder", async () => {
  const g = gated("closed");
  const server = bare([g.worker], undefined, SERVING);
  let output = "";
  server.stdout.setEncoding("utf8").on("data", (s: string) => { output += s; });
  const ended = new Promise<number | null>(done => server.once("exit", done));
  const send = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "export_model", arguments: { sessionId: g.folder, outputPath: out("closed") } } });
  let asked = 10;
  await until(() => {
    if (output.includes(`\\"stage\\":\\"relate\\"`)) return true;
    send({ jsonrpc: "2.0", id: asked++, method: "tools/call", params: { name: "server_info", arguments: {} } });
    return false;
  }, "the compiler relates");
  server.stdin.end();
  expect(await Promise.race([ended, new Promise(go => setTimeout(() => go("still running"), 10_000))])).toBe(0);
  // On Windows a process that runs in a folder, or holds a file of it, keeps it from being moved.
  await until(() => {
    try {
      renameSync(g.folder, `${g.folder}-moved`);
      return true;
    } catch {
      return false;
    }
  }, "the folder is let go", 5000);
  expect(existsSync(out("closed"))).toBe(false);
  expect(readdirSync(outFolder).filter(f => f.startsWith(".")), "no draft is left").toEqual([]);
});

test("two servers over one project write the same model, and nothing else anywhere", async () => {
  const folder = join(temp.path, "twice");
  cpSync(join(ROOT, "test", "fixtures", "shop"), folder, { recursive: true });
  const listing = () => readdirSync(folder, { recursive: true }).map(f => relative(folder, join(folder, String(f)))).sort();
  const before = listing();
  const target = join(temp.path, "two-servers");
  const servers = await Promise.all([oldClient(), oldClient()]);
  try {
    await Promise.all(servers.map((s, i) => s.client.callTool({ name: "export_model", arguments: { sessionId: folder, outputPath: join(target, `${i}.model.json`), include: ["members"] } }).then(answerOf)));
  } finally {
    await Promise.all(servers.map(s => s.close()));
  }
  const timeless = (i: number) => readFileSync(join(target, `${i}.model.json`), "utf8").replace(/"analyzedAt":"[^"]+"/, "");
  expect(timeless(0)).toBe(timeless(1));
  expect(readdirSync(target).sort()).toEqual(["0.model.json", "1.model.json"]);
  expect(listing()).toEqual(before);
});
