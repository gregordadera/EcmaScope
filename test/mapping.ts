import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED = fileURLToPath(new URL("./expected", import.meta.url));
/** Which mapping version the files in test/expected belong to, and what they held then. */
export const RECORD = join(EXPECTED, "mapping.json");

export interface MappingRecord {
  version: number;
  expected: string;
}

/** One hash of every expected file but the record, the same on every machine. */
export function expectedHash(): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(EXPECTED).filter(n => n !== "mapping.json").sort()) {
    hash.update(`${name}\0${readFileSync(join(EXPECTED, name), "utf8").replaceAll("\r\n", "\n")}\0`);
  }
  return `sha256:${hash.digest("hex")}`;
}

/** Before 0.1.0 the mapping is a draft: a change may keep its number. */
export function isDraft(providerVersion: string): boolean {
  const [major, minor] = providerVersion.split(".").map(Number);
  return major === 0 && minor === 0;
}
