import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { nodeProblem, OLDEST_NODE } from "../src/cli/node.ts";
import { preloaded } from "../src/cli/preload.ts";
import { exportInThread, OutOfMemory } from "../src/session/thread.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shop = join(root, "test", "fixtures", "shop");
const folder = mkdtempSync(join(tmpdir(), "ecmascope-cli-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The command; an export or a server never into the cache folder of the user who runs the tests. */
const run = (...args: string[]) => spawnSync(process.execPath, [join(root, "src", "cli", "main.ts"), ...args, ...(["export", "mcp"].includes(args[0]!) ? ["--no-cache"] : [])], { cwd: folder, encoding: "utf8" });

test("export writes the model into the current folder", () => {
  const { status, stdout, stderr } = run("export", shop, "--at", "2026-01-01T00:00:00Z");
  expect(stdout).toBe("shop.model.json: 2 projects, 15 types, 39 members, 50 relations\n");
  expect(stderr).toMatch(/^warning: \d imported packages are not installed/);
  expect(status).toBe(0);
  expect(readdirSync(folder)).toEqual(["shop.model.json"]);
  expect(JSON.parse(readFileSync(join(folder, "shop.model.json"), "utf8")).source.analyzedAt).toBe("2026-01-01T00:00:00.000Z");
});

test("wrong usage ends with 2, a failure with 1", () => {
  for (const args of [["import"], ["export"], ["export", "a", "b"], ["export", "a", "--at", "soon"], ["export", "a", "--nope"]]) expect(run(...args).status).toBe(2);
  const { status, stderr } = run("export", join(folder, "missing"));
  expect([status, stderr.startsWith("ecmascope: There is nothing at")]).toEqual([1, true]);
});

test("it runs where a package manager keeps the compiler elsewhere, behind a link", () => {
  const home = mkdtempSync(join(tmpdir(), "ecmascope-home-"));
  try {
    cpSync(join(root, "src"), join(home, "store", "ecmascope", "src"), { recursive: true });
    cpSync(join(root, "package.json"), join(home, "store", "ecmascope", "package.json"));
    mkdirSync(join(home, "node_modules"));
    symlinkSync(join(root, "node_modules", "typescript"), join(home, "node_modules", "typescript"), "junction");
    const { status, stderr } = spawnSync(process.execPath, [join(home, "store", "ecmascope", "src", "cli", "main.ts"), "export", shop, "--no-cache"], { cwd: home, encoding: "utf8" });
    expect([status, stderr.replace(/^warning: .*\n/gm, "")]).toEqual([0, ""]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("messages cannot drive the terminal", () => {
  const { stderr } = run("export", shop, "--at", "\u001b[2J\u202e");
  expect(stderr).toBe("ecmascope: --at is not a time: [2J\nRun ecmascope --help to see how it is used.\n");
});

// Windows has no signals to send to another process.
test.skipIf(process.platform === "win32")("stopped, it leaves nothing behind and ends with 130", async () => {
  const project = join(folder, "many"), place = join(folder, "stopped");
  mkdirSync(project);
  mkdirSync(place);
  for (let i = 0; i < 300; i++) writeFileSync(join(project, `${i}.ts`), "export const a = 1;");
  const child = spawn(process.execPath, [join(root, "src", "cli", "main.ts"), "export", project, "--no-cache"], { cwd: place });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", s => { stderr += s; });
  const ended = new Promise(done => child.on("close", done));
  // Once the compiler process is there, the command listens.
  while (child.exitCode === null && spawnSync("pgrep", ["-P", String(child.pid)]).status !== 0) await new Promise(done => setTimeout(done, 10));
  child.kill("SIGINT");
  expect(await ended).toBe(130);
  expect(stderr).toContain("stopped, nothing was written");
  expect(readdirSync(place)).toEqual([]);
});

test("code of the project in NODE_OPTIONS is found", () => {
  const file = join(shop, "evil.cjs");
  const found = (options: string, entry = shop) => preloaded(options, entry);
  for (const o of [`-r ${file.replaceAll("\\", "/")}`, `--max-old-space-size=9 --require="${file.replaceAll("\\", "\\\\")}"`, `--import=file://${file.replaceAll("\\", "/").replace(/^(?=[A-Z]:)/i, "/")}`]) expect(found(o)).toEqual([file]);
  expect(found(`--require ${file.replaceAll("\\", "/")}`, join(shop, "package.json"))).toEqual([file]);
  expect(found(`--require ${join(root, "x.cjs").replaceAll("\\", "/")} --require ${shop.replaceAll("\\", "/")}2/x.cjs --conditions=x`)).toEqual([]);
  // In quotes a backslash takes the next sign as it is.
  expect(found(`--require "${shop.replaceAll("\\", "/")}/a\\"b c.cjs"`)).toEqual([join(shop, 'a"b c.cjs')]);
});

test("help and version", () => {
  expect(run("--help").stdout).toContain("Usage: ecmascope export");
  expect(run("--version").stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
});

test("--answer-within takes seconds, and belongs to mcp", () => {
  for (const args of [["mcp", "--answer-within", "0"], ["mcp", "--answer-within", "soon"], ["export", shop, "--answer-within", "5"]]) {
    const { status, stderr } = run(...args);
    expect([status, stderr], args.join(" ")).toEqual([2, expect.stringMatching(/--answer-within/)]);
  }
});

test("only src/compiler imports the compiler", () => {
  const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts"));
  const importing = files.filter(f => /from "typescript"/.test(readFileSync(join(root, "src", f), "utf8"))).map(f => f.replaceAll("\\", "/"));
  expect(importing.sort()).toEqual(["answer", "comments", "configs", "disk", "http", "measure", "owners", "programs", "read", "relations", "routes", "shapes", "templates", "vue-resolve", "vue", "worker"].map(f => `compiler/${f}.ts`));
});

test("an older Node.js is named at the start, with what to do", () => {
  expect(nodeProblem("20.11.0")).toBe("EcmaScope needs Node.js 24.15.0 or later, and this is Node.js 20.11.0. Install a newer one from https://nodejs.org, or switch to it with your version manager.");
  for (const version of ["v23.11.1", "24.0.0", "24.14.9", "v22.22.3"]) expect(nodeProblem(version)).toMatch(/^EcmaScope needs Node\.js 24\.15\.0/);
  for (const version of ["24.15.0", "24.16.0", "v25.2.1", "26.0.0", process.versions.node]) expect(nodeProblem(version)).toBeUndefined();
  expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).engines.node).toBe(`>=${OLDEST_NODE}`);
});

test("a project too large for the memory is a message that says what to do, not a crash", async () => {
  const job = { out: join(folder, "small.model.json"), include: [], analyzedAt: "2026-01-01T00:00:00Z" };
  const failed = exportInThread(shop, job, { signal: new AbortController().signal, memoryMb: 8 });
  await expect(failed).rejects.toThrow(OutOfMemory);
  await expect(failed).rejects.toThrow("The project needs more memory than EcmaScope may use here (8 MB, a quarter of this machine). Name a part of it instead: the folder of a package, or a tsconfig.json.");
  expect(readdirSync(folder)).not.toContain("small.model.json");
});
