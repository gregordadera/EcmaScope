import { cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModel } from "../src/model/build.ts";
import type { Model } from "../src/model/model.ts";
import { QueryIndex } from "../src/query/index.ts";
import { analyze } from "../src/session/analyze.ts";
import type { TempFolder } from "./temp.ts";

/** The shop, away from this repository, whose installed packages its imports would find. */
export function shopCopy(folder: TempFolder, name = "shop"): string {
  const root = join(folder.path, name);
  cpSync(fileURLToPath(new URL("./fixtures/shop", import.meta.url)), root, { recursive: true });
  return root;
}

/** What a session's queries read of a project: its model with all parts and the index of its relations. */
export async function indexOf(root: string): Promise<QueryIndex> {
  const analysis = await analyze(root);
  const model = buildModel(analysis, { providerVersion: "0.0.0", analyzedAt: new Date("2026-01-01T00:00:00Z"), stamp: undefined }) as Model;
  return new QueryIndex(model, analysis);
}
