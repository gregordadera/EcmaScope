import type { Role } from "../analysis.ts";
import { ordinal } from "../text.ts";
import type { ModelType, RolesAnalysis } from "./model.ts";

const RULES: Record<Role, string> = {
  Page: "The page of an address: `page` in `app`, and a file in `pages`.",
  View: "What stands around a page or in its place: `layout`, `template`, `loading`, `default`, `error`, `not-found` and their kin in `app`; `_app`, `_document`, `_error`, `404` and `500` in `pages`.",
  Endpoint: "Answers requests with something other than a page: `route`, `sitemap`, `robots`, `manifest` and images made by code in `app`; a file in `pages/api`.",
  Middleware: "Sees requests first: `middleware` or `proxy` beside `app` or `pages`.",
  Startup: "Runs when the server or the browser starts: `instrumentation` and `instrumentation-client` beside `app` or `pages`.",
};

/** What the code of Angular says, read where names lead to classes. */
const FACTS: Record<string, string> = {
  Page: "The component of a route: `component: X` or `loadComponent: () => import(…).then(m => m.X)` beside a written `path`, in a file that imports from @angular/router.",
  View: "The component an app of Angular starts with: `bootstrapApplication(X)` of @angular/platform-browser, or `bootstrap: [X]` in an @NgModule.",
};

export function rolesOf(types: ModelType[]): RolesAnalysis {
  const counts = new Map<string, number>(), written = new Set<string>(), facts = new Set<string>();
  for (const { role } of types) {
    if (!role) continue;
    counts.set(role.value, (counts.get(role.value) ?? 0) + 1);
    if (role.source === "explicit") written.add(role.value);
    if (role.source === "fact") facts.add(role.value);
  }
  // Named only where the code gave a role, so that a project without Angular keeps the words it had.
  const angular = facts.size > 0;
  return {
    version: 1,
    rules: [
      ...Object.entries(RULES).map(([value, rule]) => ({ value, source: "rule" as const, rule })),
      ...(angular ? Object.entries(FACTS).map(([value, rule]) => ({ value, source: "fact" as const, rule })) : []),
      ...[...written].sort(ordinal).map(value => ({ value, source: "explicit" as const, rule: `Written in the code: @ai role="${value}". It comes before any rule.` })),
    ],
    values: [...counts].sort((a, b) => ordinal(a[0], b[0])).map(([value, types]) => ({ value, types })),
    limits: [
      angular
        ? "The files that Next.js calls by their place and name get a role, in a folder with a next.config file or with a script that runs next, and the components that routes and the start of an app of Angular name. Other frameworks are not looked at, and no role means no more than that."
        : "Only the files that Next.js calls by their place and name get a role, in a folder with a next.config file or with a script that runs next. Other frameworks are not looked at, and no role means no more than that.",
      ...(angular
        ? ["Routes count when they are written as objects with a path; routes made by code, loadChildren and the routes of libraries give no role. A role the code gives comes before a rule of Next.js."]
        : []),
      "next.config is code and is not run: other page extensions and routes it adds are not seen.",
      "A role written in the code with @ai role=\"…\" counts as written; @ai role=\"none\" keeps a rule from giving one.",
    ],
  };
}
