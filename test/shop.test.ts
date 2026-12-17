import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import type { Model } from "../src/model/model.ts";
import { PASSED, validate, VALIDATOR } from "./validator.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const expected = here("./expected/shop.expected.json");
const analyzedAt = new Date("2026-01-01T00:00:00Z");
const folder = mkdtempSync(join(tmpdir(), "ecmascope-shop-"));
/** Away from this repository, whose installed packages its imports would find. */
const shop = join(folder, "shop");
cpSync(here("./fixtures/shop"), shop, { recursive: true });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Revision and stamp hold the versions of EcmaScope and the compiler: compared for their form only. */
function comparable(model: Model): Model {
  const { revision, buildInputs } = model.source;
  return {
    ...model,
    source: { ...model.source, providerVersion: "*", revision: revision.replace(/[0-9a-f]{32}/g, "*"), ...(buildInputs === undefined ? {} : { buildInputs: buildInputs.replace(/[0-9a-f]{64}/, "*") }) },
  };
}

test("the shop becomes the expected model", async () => {
  const text = `${JSON.stringify(comparable(await exportModel(shop, { analyzedAt })), undefined, 2)}\n`;
  // To renew it after a change of the mapping: UPDATE_EXPECTED=1 npm test, then read the difference.
  if (process.env.UPDATE_EXPECTED) writeFileSync(expected, text);
  expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(expected, "utf8")));
});

test("folder and package.json are the same entry, and two runs give the same bytes", async () => {
  const a = JSON.stringify(await exportModel(shop, { analyzedAt }));
  const b = JSON.stringify(await exportModel(join(shop, "package.json"), { analyzedAt }));
  expect(b).toBe(a);
});

test("every line a declaration claims exists and holds it", async () => {
  const model = await exportModel(shop, { analyzedAt });
  const types = new Map(model.types.map(t => [t.id, t]));
  for (const m of model.members) {
    const { path } = types.get(m.type)!.files[m.file]!;
    const lines = readFileSync(join(shop, path), "utf8").split("\n").slice(m.start - 1, m.end);
    expect(lines).toHaveLength(m.end - m.start + 1);
    expect(m.loc).toBeLessThanOrEqual(lines.filter(l => l.trim() !== "").length);
    if (!m.name.startsWith("~")) expect(lines.join("\n")).toContain(m.name.replace(/^\["|"\]$/g, ""));
  }
});

test.skipIf(!VALIDATOR)("codecivitas validate --strict accepts the model", async () => {
  const file = join(folder, "shop.json");
  writeFileSync(file, JSON.stringify(await exportModel(shop, { analyzedAt })));
  expect(validate(file)).toEqual(PASSED);
});

test("the examples in the documentation and in the model are real", async () => {
  const model = await exportModel(shop, { analyzedAt });
  const ids = new Set([...model.types, ...model.members].map(x => x.id));
  const documented = [...readFileSync(here("../docs/mapping.md"), "utf8").matchAll(/`([tm]:@example[^`]+)`/g)].map(m => m[1]!);
  expect(documented.length).toBeGreaterThan(2);
  for (const id of [...documented, ...model.analyses.members.idForms.map(f => f.example)]) expect(ids).toContain(id);
});
