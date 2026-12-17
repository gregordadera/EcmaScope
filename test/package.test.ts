/**
 * The package as users get it: `npm pack` (which builds through `prepack`), the tarball installed into an empty folder
 * outside the repository with `--ignore-scripts`, and the installed command started by Node.js there. That finds what the
 * repository would hide: a file missing from `files`, a path that only resolves in the source tree, a private file packed.
 *
 * Only this package is installed, with the dependencies it names; nothing of the test pool or of test/fixtures.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { OLDEST_NODE } from "../src/cli/node.ts";
import { cleanEnvironment, ROOT } from "./mcp.ts";

interface Manifest {
  name: string;
  mcpName: string;
  version: string;
  private?: boolean;
  license: string;
  type: string;
  bin: Record<string, string>;
  exports: unknown;
  files: string[];
  engines: { node: string };
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
}
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest;

/** Paths private to the repository (CLAUDE.md): never in a package. */
const PRIVATE = /(^|\/)(konzept|prompts|scripts|\.claude|\.github)(\/|$)|(^|\/)UEBERGABE_[^/]*$|(^|\/)CLAUDE\.md$/i;

describe("package.json", () => {
  test("names one command and no programming interface", () => {
    expect(manifest).toMatchObject({ name: "ecmascope", license: "Apache-2.0", type: "module", bin: { ecmascope: "dist/cli/main.js" } });
    // No import of the package or of a file in it resolves: the layout under src/ stays free to change.
    expect(manifest.exports).toEqual({});
  });

  test("ships the built code and the notices, built before every pack", () => {
    expect(manifest.files).toEqual(["dist", "NOTICE"]);
    expect(manifest.scripts.prepack).toBe("npm run build");
  });

  test("is the server server.json describes to the MCP Registry, in the same version", () => {
    const server = JSON.parse(readFileSync(join(ROOT, "server.json"), "utf8")) as { name: string; version: string; description: string; packages: { identifier: string; version: string }[] };
    expect(server.name).toBe(manifest.mcpName);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect([server.version, ...server.packages.map(p => p.version)]).toEqual([manifest.version, manifest.version]);
    expect(server.packages.map(p => p.identifier)).toEqual([manifest.name]);
  });

  test("asks for the Node.js the start checks for, and binds every dependency exactly", () => {
    expect(manifest.engines.node).toBe(`>=${OLDEST_NODE}`);
    for (const [name, version] of Object.entries(manifest.dependencies)) expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

/** npm is a .cmd file on Windows and needs a shell there; the words are quoted by hand. */
function npm(args: string[], cwd: string): string {
  const options = { cwd, encoding: "utf8", timeout: 300_000, env: cleanEnvironment() } as const;
  const r = process.platform === "win32" ? spawnSync(["npm", ...args.map(a => `"${a}"`)].join(" "), { ...options, shell: true }) : spawnSync("npm", args, options);
  if (r.status !== 0) throw new Error(`npm ${args[0]} failed (exit ${r.status}): ${r.stderr}${r.error?.message ?? ""}`);
  return r.stdout;
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

describe("the packed command, installed outside the repository", () => {
  const folder = mkdtempSync(join(tmpdir(), "ecmascope-package-"));
  /** Somebody else's folder with ecmascope as its only dependency. */
  const user = join(folder, "user");
  const installed = join(user, "node_modules", "ecmascope");
  let packed: string[] = [];
  let main = "";
  const run = (args: string[]) => spawnSync(process.execPath, [main, ...args], { cwd: user, env: cleanEnvironment(), encoding: "utf8", timeout: 300_000 });

  beforeAll(() => {
    const out = join(folder, "tarball");
    cpSync(join(ROOT, "test", "fixtures", "shop"), join(folder, "shop"), { recursive: true });
    mkdirSync(out);
    // Without --ignore-scripts: prepack is ours and builds dist.
    const [pack] = JSON.parse(npm(["pack", "--json", "--pack-destination", out], ROOT)) as { filename: string; files: { path: string }[] }[];
    packed = pack!.files.map(f => f.path).sort();
    mkdirSync(user);
    writeFileSync(join(user, "package.json"), JSON.stringify({ name: "somebody-else", private: true }));
    npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline", "--loglevel", "error", join(out, pack!.filename)], user);
    main = join(installed, (JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as Manifest).bin.ecmascope!);
  }, 600_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  test("the tarball holds the command, the licenses and the README, and nothing private or of the sources", () => {
    for (const needed of ["package.json", "README.md", "LICENSE", "NOTICE", "dist/cli/main.js", "dist/compiler/worker.js", "dist/session/thread.js"]) expect(packed).toContain(needed);
    expect(packed.filter(f => !/^(dist\/.+\.js|package\.json|README\.md|LICENSE|NOTICE)$/.test(f))).toEqual([]);
    expect(packed.filter(f => PRIVATE.test(f) || /\.(map|ts|tsbuildinfo)$/.test(f))).toEqual([]);
  });

  test("the installed files carry no path of the machine that built them", () => {
    // Folders of this machine, as they are written in JavaScript, JSON or a path with either slash.
    const roots = [ROOT, dirname(ROOT), homedir()].flatMap(p => [p, p.replace(/\\/g, "/"), p.replace(/\\/g, "\\\\")]).filter(p => p.length > 3);
    const hits: string[] = [];
    for (const file of walk(installed)) {
      const text = readFileSync(file, "utf8");
      const name = relative(installed, file);
      for (const root of roots) if (text.includes(root)) hits.push(`${name}: ${root}`);
    }
    expect(hits).toEqual([]);
  });

  test("starts as a command with a shebang and tells its version", () => {
    expect(readFileSync(main, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
    const { status, stdout, stderr } = run(["--version"]);
    expect([status, stdout, stderr]).toEqual([0, `${manifest.version}\n`, ""]);
  });

  test("offers nothing to import", () => {
    for (const spec of ["ecmascope", "ecmascope/dist/export.js", "ecmascope/package.json"]) {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(spec)})`], { cwd: user, env: cleanEnvironment(), encoding: "utf8" });
      expect(r.status, spec).not.toBe(0);
      expect(r.stderr, spec).toMatch(/ERR_PACKAGE_PATH_NOT_EXPORTED/);
    }
  });

  test("exports a small project of its own to the model the sources make", () => {
    const out = join(folder, "shop.model.json");
    const { status, stdout, stderr } = run(["export", join(folder, "shop"), "--out", out, "--no-cache"]);
    expect(status, stderr).toBe(0);
    expect(stdout).toMatch(/shop\.model\.json: \d+ projects?, \d+ types?, \d+ members?, \d+ relations?\n$/);
    const model = JSON.parse(readFileSync(out, "utf8")) as { schema: string; source: { providerVersion: string }; types: { id: string }[]; members: { id: string }[]; warnings: string[] };
    const expected = JSON.parse(readFileSync(join(ROOT, "test", "expected", "shop.expected.json"), "utf8")) as typeof model;
    // The shop is not installed: what the model says about that is all that stands on stderr.
    expect(stderr).toBe(model.warnings.map(w => `warning: ${w}\n`).join(""));
    expect(model.warnings).toEqual(expected.warnings);
    expect(model.schema).toBe("codecivitas.model/0.1");
    expect(model.source.providerVersion).toBe(manifest.version);
    expect([...model.types, ...model.members].map(x => x.id).sort()).toEqual([...expected.types, ...expected.members].map(x => x.id).sort());
  });

  test("ecmascope mcp answers initialize and tools/list", async () => {
    const child = spawn(process.execPath, [main, "mcp", "--no-cache"], { cwd: user, env: cleanEnvironment(), stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (s: string) => { stderr += s; });
    const answers = new Map<number, { result?: Record<string, unknown> }>();
    const waiting = new Map<number, () => void>();
    let buffer = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
        const message = JSON.parse(buffer.slice(0, i)) as { id?: number; result?: Record<string, unknown> };
        if (typeof message.id !== "number") continue;
        answers.set(message.id, message);
        waiting.get(message.id)?.();
      }
    });
    const ask = (id: number, method: string, params: Record<string, unknown> = {}) => new Promise<{ result?: Record<string, unknown> }>(done => {
      waiting.set(id, () => done(answers.get(id)!));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    try {
      const init = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "package-test", version: "1" } });
      expect(init.result).toMatchObject({ serverInfo: { name: "ecmascope", version: manifest.version } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      const list = await ask(2, "tools/list");
      const names = (list.result!.tools as { name: string }[]).map(t => t.name);
      expect(names.sort()).toEqual(["describe_symbol", "export_model", "find_symbol", "find_usages", "server_info"]);
    } finally {
      child.kill();
    }
    expect(stderr).toBe("");
  });
});
