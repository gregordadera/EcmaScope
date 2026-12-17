import { statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** The files of a project that NODE_OPTIONS makes every Node.js process load before its own code. */
export function preloaded(options: string, entry: string): string[] {
  const folder = statSync(entry, { throwIfNoEntry: false })?.isDirectory() ? entry : resolve(entry, "..");
  return loadedBy(options).filter(file => {
    const inside = relative(folder, file);
    return inside !== "" && !isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`);
  });
}

/** Every file that NODE_OPTIONS makes every Node.js process load before its own code. */
export function loadedBy(options: string): string[] {
  const words = split(options);
  return words.flatMap((word, i) => {
    const [, joined] = /^(?:--require|--import|--loader|--experimental-loader)=(.+)$/.exec(word) ?? [];
    const named = joined ?? (/^(-r|--require|--import|--loader|--experimental-loader)$/.test(word) ? words[i + 1] : undefined);
    return named === undefined ? [] : [resolve(named.replace(/^file:\/\/(\/(?=[A-Za-z]:))?/, ""))];
  });
}

/** The words of NODE_OPTIONS as Node.js reads them: quotes hold a word together, and in them a backslash takes the next sign as it is. */
function split(options: string): string[] {
  const words = [""];
  let isQuoted = false;
  for (let i = 0; i < options.length; i++) {
    const c = options[i]!;
    if (c === "\\" && isQuoted) words[words.length - 1] += options[++i] ?? "";
    else if (c === '"') isQuoted = !isQuoted;
    else if (c === " " && !isQuoted) words.push("");
    else words[words.length - 1] += c;
  }
  return words.filter(w => w !== "");
}
