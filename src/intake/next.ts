import type { Role } from "../analysis.ts";
import { pageModule } from "../files.ts";

/** What Next.js calls a file for, by its place and name: see `Role`. */
const APP: Record<string, Role> = {
  page: "Page",
  layout: "View", template: "View", loading: "View", default: "View", error: "View", "global-error": "View",
  "not-found": "View", "global-not-found": "View", forbidden: "View", unauthorized: "View",
  route: "Endpoint", sitemap: "Endpoint",
};
/** Only in `app` itself. */
const APP_TOP: Record<string, Role> = { robots: "Endpoint", manifest: "Endpoint" };
const IMAGE = /^(icon|apple-icon|opengraph-image|twitter-image)\d?$/;
/** Only in `pages` itself. */
const PAGES: Record<string, Role> = { _app: "View", _document: "View", _error: "View", 404: "View", 500: "View" };
/** Beside `app` and `pages`. */
const BESIDE: Record<string, Role> = { middleware: "Middleware", proxy: "Middleware", instrumentation: "Startup", "instrumentation-client": "Startup" };

/** The Next.js apps of a repository. Its configuration is code and is not run: only the usual places count. */
export class NextApps {
  /** How paths in an app begin, and those of its `app` and `pages`. The innermost app comes first. */
  private readonly apps: { start: string; base: string }[];

  /** `folders` are all those of the repository that were entered. */
  constructor(apps: Iterable<string>, folders: Set<string>) {
    this.apps = [...apps].sort((a, b) => b.length - a.length).map(folder => {
      const start = folder === "" ? "" : `${folder}/`;
      // As Next.js does: what stands in the folder itself comes before `src`.
      const isHere = folders.has(`${start}app`) || folders.has(`${start}pages`);
      const isInSource = folders.has(`${start}src/app`) || folders.has(`${start}src/pages`);
      return { start, base: !isHere && isInSource ? `${start}src/` : start };
    });
  }

  role(path: string): Role | undefined {
    const app = this.apps.find(a => path.startsWith(a.start));
    if (!app || !path.startsWith(app.base)) return undefined;
    const module = pageModule(path.slice(app.base.length));
    if (module === undefined) return undefined;
    const [first, ...rest] = module.split("/");
    if (rest.length === 0) return own(BESIDE, first!);
    const name = rest.at(-1)!, isTop = rest.length === 1;
    // Folders that start with _ hold code that is no page.
    if (first === "app") {
      if (rest.slice(0, -1).some(f => f.startsWith("_"))) return undefined;
      return own(APP, name) ?? (isTop ? own(APP_TOP, name) : undefined) ?? (IMAGE.test(name) ? "Endpoint" : undefined);
    }
    if (first === "pages") return rest[0] === "api" ? "Endpoint" : (isTop ? own(PAGES, name) : undefined) ?? "Page";
    return undefined;
  }
}

/** A name out of the project can be `constructor`. */
function own(roles: Record<string, Role>, name: string): Role | undefined {
  return Object.hasOwn(roles, name) ? roles[name] : undefined;
}
