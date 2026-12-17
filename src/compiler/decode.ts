import { readFileSync } from "node:fs";

/** The text of a file as the compiler reads it: UTF-8, or UTF-16 when it says so. */
export function decode(source: string | Buffer): string {
  const bytes = typeof source === "string" ? readFileSync(source) : source;
  return new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : "utf-8").decode(bytes);
}
