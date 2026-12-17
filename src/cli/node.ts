/** The oldest Node.js that EcmaScope runs on, as package.json says in `engines`. The parser of Angular templates needs it. */
export const OLDEST_NODE = "24.15.0";

/**
 * What to tell someone whose Node.js is too old. Older versions start, but fail later with words that do not say why:
 * the compiler process cannot be kept inside the project without the permission model.
 */
export function nodeProblem(version: string): string | undefined {
  const parts = (text: string) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(text) ?? []).slice(1).map(Number);
  const [have, need] = [parts(version), parts(OLDEST_NODE)];
  const first = have.findIndex((n, i) => n !== need[i]);
  if (have.length === 3 && (first < 0 || have[first]! > need[first]!)) return undefined;
  return `EcmaScope needs Node.js ${OLDEST_NODE} or later, and this is Node.js ${version.replace(/^v/, "")}. Install a newer one from https://nodejs.org, or switch to it with your version manager.`;
}
