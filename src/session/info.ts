import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPILER_MEMORY_MB, COMPILER_SILENCE_MS, IDLE_MS, MAX_BYTES, MAX_FILES, MAX_PROJECTS, PROJECT_MEMORY_MB } from "../limits.ts";
import { MAPPING_VERSION } from "../model/build.ts";
import { MODEL_SCHEMA } from "../model/model.ts";
import { ALL_PARTS, DEFAULT_INCLUDE, type Part } from "../model/parts.ts";

export type { Part } from "../model/parts.ts";

/** What export_model writes when the caller names no parts, as the contract says. */
export const DEFAULT_PARTS: readonly Part[] = DEFAULT_INCLUDE;

/** What EcmaScope is and what it may use, for an agent and for CodeCivitas: the fixed part of server_info. */
export interface About {
  compiler: string;
  mappingVersion: number;
  schema: string;
  /** The parts export_model can add to a model. */
  parts: Part[];
  limits: {
    files: number; fileBytes: number; projectMemoryMb: number; compilerMemoryMb: number; compilerSilenceSeconds: number;
    projects: number; idleMinutes: number;
  };
}

export function about(): About {
  return {
    compiler: `typescript ${compilerVersion()}`,
    mappingVersion: MAPPING_VERSION,
    schema: MODEL_SCHEMA,
    parts: [...ALL_PARTS],
    limits: {
      files: MAX_FILES, fileBytes: MAX_BYTES, projectMemoryMb: PROJECT_MEMORY_MB, compilerMemoryMb: COMPILER_MEMORY_MB,
      compilerSilenceSeconds: COMPILER_SILENCE_MS / 1000, projects: MAX_PROJECTS, idleMinutes: IDLE_MS / 60_000,
    },
  };
}

let known: string | undefined;

/** The version of the compiler, read from its package.json: the compiler itself is loaded in the compiler process only. */
export function compilerVersion(): string {
  const folder = dirname(dirname(fileURLToPath(import.meta.resolve("typescript"))));
  return (known ??= (JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version: string }).version);
}
