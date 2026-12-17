import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { answerOf, oldClient, ROOT } from "./mcp.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());
/** Away from this repository, whose installed packages its imports would find. */
const copy = (name: string) => {
  const folder = join(temp.path, name);
  cpSync(join(ROOT, "test", "fixtures", "shop"), folder, { recursive: true });
  return folder;
};
const shop = copy("shop");
const out = (name: string) => join(temp.path, "out", `${name}.model.json`);
mkdirSync(join(temp.path, "out"));

/** A server started for this alone, which knows nothing of the project. */
async function fresh<T>(use: (call: (args: Record<string, unknown>) => Promise<Record<string, unknown>>, info: () => Promise<Record<string, unknown>>) => Promise<T>): Promise<T> {
  const server = await oldClient();
  try {
    return await use(
      async args => answerOf(await server.client.callTool({ name: "export_model", arguments: args })),
      async () => answerOf(await server.client.callTool({ name: "server_info", arguments: {} })),
    );
  } finally {
    await server.close();
  }
}

const itemsOf = (info: Record<string, unknown>) => (info.projects as { items: Record<string, unknown>[] }).items;
const stateOf = (path: string) => ({ bytes: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs });

/** The revision of the shop as the caller has it: with members, and without. */
let revision: string;
beforeAll(async () => {
  await fresh(async call => {
    revision = (await call({ sessionId: shop, outputPath: out("first"), include: ["members"] })).revision as string;
    await call({ sessionId: shop, outputPath: out("bare") });
  });
  expect(revision).toMatch(/^r2:[0-9a-f]{32}-[0-9a-f]{32}$/);
});

test("unchanged is told from the revision alone, by a server that just started, without an analysis", async () => {
  await fresh(async (call, info) => {
    const unchanged = { schema: "codecivitas.model/0.1", revision, unchanged: true, loaded: false };

    // Nothing at the output path: nothing is made there.
    expect(await call({ sessionId: shop, outputPath: out("none"), include: ["members"], unlessRevision: revision })).toEqual({ outputPath: out("none"), ...unchanged });
    expect(existsSync(out("none"))).toBe(false);

    // An empty file, and the earlier model: neither is touched.
    writeFileSync(out("empty"), "");
    copyFileSync(out("first"), out("earlier"));
    const past = new Date(Date.now() - 60_000);
    for (const name of ["empty", "earlier"]) utimesSync(out(name), past, past);
    const before = [stateOf(out("empty")), stateOf(out("earlier"))];
    expect(await call({ sessionId: shop, outputPath: out("empty"), include: ["members"], unlessRevision: revision })).toEqual({ outputPath: out("empty"), ...unchanged });
    expect(await call({ sessionId: shop, outputPath: out("earlier"), include: ["members"], unlessRevision: revision })).toEqual({ outputPath: out("earlier"), schema: unchanged.schema, revision, parts: ["members"], unchanged: true, loaded: false });
    expect([stateOf(out("empty")), stateOf(out("earlier"))]).toEqual(before);

    // Saved again with the same content.
    const file = join(shop, "src", "main.tsx");
    writeFileSync(file, readFileSync(file));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(await call({ sessionId: shop, outputPath: out("saved"), include: ["members"], unlessRevision: revision })).toEqual({ outputPath: out("saved"), ...unchanged });

    // The compiler did not relate anything: no project is loaded.
    const told = await info();
    expect(told.sessions).toEqual([]);
    expect(itemsOf(told)).toMatchObject([{ sessionId: shop, state: "checked" }]);

    // A model of other parts at the output path: the caller's word does not fit it.
    copyFileSync(out("bare"), out("other-parts"));
    const answer = await call({ sessionId: shop, outputPath: out("other-parts"), include: ["members"], unlessRevision: revision });
    expect(answer).toMatchObject({ revision, parts: ["members"], counts: expect.any(Object) });
    expect(JSON.parse(readFileSync(out("other-parts"), "utf8")).source.parts).toEqual(["members"]);
  });
});

test("a change of content gives a new file with a new revision", async () => {
  const file = join(shop, "src", "main.tsx"), text = readFileSync(file, "utf8");
  try {
    writeFileSync(file, `${text}\nexport class Added {}\n`);
    await fresh(async call => {
      const answer = await call({ sessionId: shop, outputPath: out("changed"), include: ["members"], unlessRevision: revision });
      expect(answer.unchanged).toBeUndefined();
      expect(answer.revision).not.toBe(revision);
      expect(JSON.parse(readFileSync(out("changed"), "utf8")).source.revision).toBe(answer.revision);
    });
  } finally {
    writeFileSync(file, text);
  }
});

test("a file saved right after a call is seen by the next: export_model never answers from an earlier look", async () => {
  const file = join(shop, "src", "main.tsx"), text = readFileSync(file, "utf8");
  try {
    await fresh(async (call, info) => {
      const first = (await call({ sessionId: shop, outputPath: out("look-first"), include: ["members"] })).revision as string;
      // This call looks at the inputs and finds them unchanged; the next comes at once.
      expect(await call({ sessionId: shop, outputPath: out("look-same"), include: ["members"], unlessRevision: first })).toMatchObject({ unchanged: true, loaded: false });
      writeFileSync(file, `${text}\nexport class Added {}\n`);
      const changed = await call({ sessionId: shop, outputPath: out("look-changed"), include: ["members"], unlessRevision: first });
      expect(changed.unchanged).toBeUndefined();
      expect(changed.revision).not.toBe(first);
      // Back as it was: the stamp says so at once, and nothing is written.
      writeFileSync(file, text);
      expect(await call({ sessionId: shop, outputPath: out("look-back"), include: ["members"], unlessRevision: first })).toMatchObject({ revision: first, unchanged: true, loaded: false });
      expect(existsSync(out("look-back"))).toBe(false);
      expect(itemsOf(await info())).toMatchObject([{ state: "current", analyses: 2 }]);
    });
  } finally {
    writeFileSync(file, text);
  }
});

test("a revision without a stamp, or of a form not ours, is answered after an analysis", async () => {
  // node_modules without a mark that is known: no stamp.
  const unmarked = copy("unmarked");
  mkdirSync(join(unmarked, "node_modules"));
  const stampless = await fresh(async call => (await call({ sessionId: unmarked, outputPath: out("unmarked") })).revision as string);
  expect(stampless).toMatch(/^r2:-[0-9a-f]{32}$/);
  await fresh(async (call, info) => {
    expect(await call({ sessionId: unmarked, outputPath: out("unmarked-again"), unlessRevision: stampless })).toEqual({
      outputPath: out("unmarked-again"), schema: "codecivitas.model/0.1", revision: stampless, parts: [], unchanged: true, loaded: true,
    });
    expect(existsSync(out("unmarked-again"))).toBe(false);
    expect(itemsOf(await info())).toMatchObject([{ state: "current", analyses: 1 }]);
  });

  await fresh(async (call, info) => {
    for (const [name, foreign] of [["foreign", "sha256:0123"], ["without-stamp", `r2:-${revision.split("-")[1]}`]] as const) {
      const answer = await call({ sessionId: shop, outputPath: out(name), include: ["members"], unlessRevision: foreign });
      expect(answer).toMatchObject({ revision, counts: expect.any(Object) });
      expect(existsSync(out(name))).toBe(true);
    }
    // The analysis in memory answers the next caller that has its revision.
    expect(await call({ sessionId: shop, outputPath: out("known"), include: ["members"], unlessRevision: revision })).toMatchObject({ unchanged: true, loaded: false });
    expect(itemsOf(await info())).toMatchObject([{ state: "current", analyses: 1 }]);
  });
});
