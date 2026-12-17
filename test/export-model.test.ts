import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { answerOf, errorOf, MAIN, oldClient, ROOT, type Started } from "./mcp.ts";
import { TempFolder } from "./temp.ts";
import { PASSED, validate, VALIDATOR } from "./validator.ts";

const temp = new TempFolder();
/** Away from this repository, whose installed packages its imports would find. */
const shop = join(temp.path, "shop");
cpSync(join(ROOT, "test", "fixtures", "shop"), shop, { recursive: true });
const out = (name: string) => join(temp.path, "out", `${name}.model.json`);

let server: Started;
beforeAll(async () => { server = await oldClient(); });
afterAll(async () => {
  await server.close();
  temp.remove();
});

const call = (args: Record<string, unknown>) => server.client.callTool({ name: "export_model", arguments: args });
const PARTS = ["members", "memberEdgesCompact", "notes", "summaries", "httpCalls"];

test("the answer tells what the file holds, in the words of the contract, for every choice of parts", async () => {
  const choices = Array.from({ length: 2 ** PARTS.length }, (_, bits) => PARTS.filter((_, i) => bits & (1 << i)));
  const answers = await Promise.all(choices.map((include, i) => call({ sessionId: shop, outputPath: out(`choice-${i}`), ...(i === 0 ? {} : { include }) }).then(answerOf)));
  for (const [i, answer] of answers.entries()) {
    const file = out(`choice-${i}`);
    const model = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(answer)).toEqual(["outputPath", "schema", "revision", "parts", "counts", "warnings"]);
    expect(answer).toEqual({ outputPath: file, schema: "codecivitas.model/0.1", revision: model.source.revision, parts: model.source.parts, counts: model.source.counts, warnings: model.warnings });
    // Member relations bring the members.
    const wanted = new Set(choices[i]!.includes("memberEdgesCompact") ? [...choices[i]!, "members"] : choices[i]);
    expect(model.source.parts).toEqual(PARTS.filter(p => wanted.has(p)));
    if (!wanted.has("members")) expect(model.source.counts.members).toBe(0);
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(8192);
  }
  // One analysis for all of them: the revision does not depend on the parts.
  expect(new Set(answers.map(a => a.revision)).size).toBe(1);
  expect(answers[0]!.parts).toEqual([]);
});

test.skipIf(!VALIDATOR)("codecivitas validate --strict --result accepts model and answer, for every choice of parts", async () => {
  for (let bits = 0; bits < 2 ** PARTS.length; bits++) {
    const include = PARTS.filter((_, i) => bits & (1 << i));
    const file = out(`checked-${bits}`), result = join(temp.path, `result-${bits}.json`);
    writeFileSync(result, JSON.stringify(answerOf(await call({ sessionId: shop, outputPath: file, ...(bits === 0 ? {} : { include }) }))));
    expect(validate(file, result), include.join(",")).toEqual(PASSED);
  }
  // 32 choices, each checked by a process of its own.
}, 300_000);

test("with all parts the file is that of the command line, byte for byte", async () => {
  const file = out("all");
  answerOf(await call({ sessionId: shop, outputPath: file, include: PARTS }));
  const cli = join(temp.path, "cli.model.json");
  execFileSync(process.execPath, [MAIN, "export", shop, "--out", cli, "--no-cache"], { cwd: temp.path, stdio: "ignore" });
  const timeless = (path: string) => readFileSync(path, "utf8").replace(/"analyzedAt":"[^"]+"/, "");
  expect(timeless(file)).toBe(timeless(cli));
});

test("every refusal says what to do next, and nothing is written", async () => {
  const notModel = join(temp.path, "notes.json");
  writeFileSync(notModel, `{ "mine": true }`);
  const before = statSync(notModel).mtimeMs;
  const refusals: [Record<string, unknown>, string | RegExp][] = [
    [{ sessionId: shop, outputPath: out("x"), solution: shop }, "Unknown argument: solution. export_model takes sessionId, outputPath, include, unlessRevision."],
    [{ sessionId: shop, outputPath: out("x"), include: ["memberEdges", "usage"] }, "Unknown include value(s): memberEdges, usage. Known: members, memberEdgesCompact, notes, summaries, httpCalls."],
    [{ outputPath: out("x") }, /^export_model needs sessionId: Absolute path/],
    [{ sessionId: "shop", outputPath: out("x") }, "sessionId must be an absolute path: of a folder, a package.json or a tsconfig.json."],
    [{ sessionId: join(temp.path, "nothing"), outputPath: out("x") }, `There is nothing at ${join(temp.path, "nothing")}.`],
    [{ sessionId: join(shop, "src", "main.tsx"), outputPath: out("x") }, /is neither a folder nor a package\.json or tsconfig\.json\.$/],
    [{ sessionId: shop, outputPath: notModel }, `${notModel} exists and is not a model. It was not touched. Name another file.`],
    [{ sessionId: shop, outputPath: join(temp.path, "x.txt") }, `The output must be a .json file: ${join(temp.path, "x.txt")}`],
    [{ sessionId: shop, outputPath: "x.json" }, "outputPath must be an absolute path of a .json file: x.json"],
  ];
  for (const [args, sentence] of refusals) {
    const text = errorOf(await call(args));
    if (typeof sentence === "string") expect(text).toBe(sentence);
    else expect(text).toMatch(sentence);
  }
  expect(statSync(notModel).mtimeMs).toBe(before);
  expect(readFileSync(notModel, "utf8")).toBe(`{ "mine": true }`);

  const broken = join(temp.path, "broken");
  mkdirSync(broken);
  writeFileSync(join(broken, "tsconfig.json"), "{ nope");
  expect(errorOf(await call({ sessionId: join(broken, "tsconfig.json"), outputPath: out("broken") }))).toMatch(/tsconfig\.json:1: /);
});

test("missing folders of the output are made", async () => {
  const file = join(temp.path, "deep", "er", "shop.json");
  expect(answerOf(await call({ sessionId: shop, outputPath: file })).outputPath).toBe(file);
  expect(JSON.parse(readFileSync(file, "utf8")).schema).toBe("codecivitas.model/0.1");
});
