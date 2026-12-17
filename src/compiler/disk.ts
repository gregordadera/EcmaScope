import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import ts from "typescript";
import { MAX_DECLARATION_BYTES } from "../limits.ts";

/** The files the compiler may see: those inside one folder, links included only when they lead to a place inside. */
export class Disk {
  /** Absolute, with links resolved. */
  readonly boundary: string;
  private readonly start: string;
  private readonly known = new Map<string, string | undefined>();

  constructor(boundary: string) {
    this.boundary = realpathSync.native(boundary);
    this.start = this.boundary.endsWith(sep) ? this.boundary : this.boundary + sep;
  }

  contains(path: string): boolean {
    return path === this.boundary || path.startsWith(this.start);
  }

  /** The path behind links, when it exists and lies inside. */
  real(path: string): string | undefined {
    if (this.known.has(path)) return this.known.get(path);
    let real: string | undefined;
    try {
      const target = realpathSync.native(path);
      real = this.contains(target) ? target : undefined;
    } catch {
      real = undefined;
    }
    this.known.set(path, real);
    return real;
  }

  fileExists(path: string): boolean {
    return this.contains(resolve(path)) && ts.sys.fileExists(path) && this.real(path) !== undefined;
  }

  directoryExists(path: string): boolean {
    return this.contains(resolve(path)) && ts.sys.directoryExists(path) && this.real(path) !== undefined;
  }

  readFile(path: string): string | undefined {
    return this.fileExists(path) && (ts.sys.getFileSize?.(path) ?? 0) <= MAX_DECLARATION_BYTES ? ts.sys.readFile(path) : undefined;
  }

  directories(path: string): string[] {
    return this.directoryExists(path) ? ts.sys.getDirectories(path) : [];
  }
}

/** The compiler writes paths with forward slashes only, and checks that we do too. */
export function slashes(path: string): string {
  return path.replaceAll("\\", "/");
}
