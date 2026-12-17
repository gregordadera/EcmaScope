// A second server on the same store, for test/store.test.ts: it writes or reads one key over and over, and says what it saw.
//   node test/store-child.ts write|read <folder> <saved.v8> <times> [<stop>]
// A reader reads `times` times at least, and on until the file `stop` is there: then once more, after the last write.
import { existsSync, readFileSync } from "node:fs";
import { deserialize } from "node:v8";
import { Store, type Saved } from "../src/session/store.ts";

const [mode, folder, file, times, stop] = process.argv.slice(2) as [string, string, string, string, string | undefined];
const saved = deserialize(readFileSync(file)) as Saved;
const store = new Store({ folder, megabytes: 1024 });
const key = store.keyOf(saved.analysis.project.root, saved.analysis.project.top);
const seen = { stored: 0, notStored: 0, reads: 0, valid: 0, missing: 0, discarded: [] as string[], wrong: 0 };
for (let i = 0, done = false; i < Number(times) || (mode === "read" && stop !== undefined && !done); i++) {
  done ||= stop !== undefined && existsSync(stop);
  if (mode === "write") {
    const { bytes } = await store.write(key, saved);
    if (bytes === undefined) seen.notStored++;
    else seen.stored++;
  } else {
    seen.reads++;
    const found = await store.read(key);
    if (found.value) {
      if (found.value.analysis.project.files.length === saved.analysis.project.files.length && found.value.stamp === saved.stamp) seen.valid++;
      else seen.wrong++;
    } else if (found.discarded) seen.discarded.push(found.note!);
    else seen.missing++;
  }
}
process.stdout.write(JSON.stringify(seen));
