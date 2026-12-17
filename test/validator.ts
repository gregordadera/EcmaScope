import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * The command of `codecivitas validate`, which checks a model against the contract. It is the devDependency
 * `codecivitas`, bound exactly, as the guide for providers in CodeCivitas says (schema/README.md, "In the tests of a
 * provider"). ECMASCOPE_VALIDATOR, the path of another `codecivitas` command, comes first: to try a build of CodeCivitas
 * that is not on npm yet. Without either the contract tests are skipped.
 */
export const VALIDATOR: string | undefined = process.env.ECMASCOPE_VALIDATOR || installed();

function installed(): string | undefined {
  const folder = join(ROOT, "node_modules", "codecivitas");
  const manifest = join(folder, "package.json");
  if (!existsSync(manifest)) return undefined;
  const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as { bin: string | Record<string, string> };
  return join(folder, typeof bin === "string" ? bin : bin.codecivitas!);
}

export interface Checked {
  /** 0 passed; 1 the file breaks the format or, with --strict, says something doubtful; 2 the call lacked something. */
  status: number | null;
  /** Errors and warnings, one line each; infos fail nothing and are left out. */
  findings: string[];
  stderr: string;
}

/**
 * `codecivitas validate <file> --strict --json`, with `--result` when the answer of export_model is given. Decided by the
 * exit code; the findings are read from the one JSON object on stdout, so that a failure shows why.
 */
export function validate(file: string, result?: string): Checked {
  const run = spawnSync(process.execPath, [VALIDATOR!, "validate", file, "--strict", "--json", ...(result === undefined ? [] : ["--result", result])], { encoding: "utf8" });
  let report: { files?: { findings: { level: string; code: string; path: string; message: string }[] }[] } | undefined;
  try {
    report = JSON.parse(run.stdout) as typeof report;
  } catch {
    // No JSON: the exit code and stderr say why.
  }
  const findings = (report?.files ?? []).flatMap(f => f.findings.filter(x => x.level !== "info").map(x => `${x.level} ${x.code} at ${x.path}: ${x.message}`));
  return { status: run.status, findings, stderr: run.stderr };
}

/** What a model that passes gives. */
export const PASSED: Checked = { status: 0, findings: [], stderr: "" };
