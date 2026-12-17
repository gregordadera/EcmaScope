import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Model } from "../src/model/model.ts";

/** A folder for the projects of one test file. */
export class TempFolder {
  readonly path = mkdtempSync(join(tmpdir(), "ecmascope-test-"));

  /** Writes files into a folder of that name and returns its path. */
  project(files: Record<string, string>, name = "project"): string {
    const root = join(this.path, name);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  }

  remove(): void {
    // A process that was just stopped can still hold the folder for a moment on Windows.
    rmSync(this.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export const ids = (model: Model): string[] => [...model.projects, ...model.types, ...model.members].map(x => x.id).sort();
