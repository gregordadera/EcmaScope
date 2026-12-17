import { readFileSync } from "node:fs";

/** The version of EcmaScope, as its package.json says. */
export const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
