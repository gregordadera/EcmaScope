import { afterEach, beforeEach, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { NextApps } from "../src/intake/next.ts";
import { parseManifest } from "../src/intake/workspace.ts";
import type { Model } from "../src/model/model.ts";
import { TempFolder } from "./temp.ts";

let temp: TempFolder;
beforeEach(() => { temp = new TempFolder(); });
afterEach(() => temp.remove());

const modules = (model: Model) => model.types.filter(t => t.nativeKind === "module");
const named = (model: Model) => Object.fromEntries(modules(model).map(t => [t.files[0]!.path, t.role ? `${t.role.value}: ${t.name}` : t.name]));

test("what Next.js calls by its place has a role", () => {
  const apps = new NextApps(["", "web"], new Set(["app", "web/src/app", "web/src/pages"]));
  const roles = (...paths: string[]) => paths.map(p => apps.role(p));
  expect(roles("app/page.tsx", "app/(shop)/[id]/page.js", "app/x/layout.tsx", "app/not-found.jsx", "app/api/x/route.ts", "app/x/sitemap.ts", "app/robots.ts", "app/x/icon2.tsx"))
    .toEqual(["Page", "Page", "View", "View", "Endpoint", "Endpoint", "Endpoint", "Endpoint"]);
  expect(roles("middleware.ts", "proxy.ts", "instrumentation.ts", "instrumentation-client.js")).toEqual(["Middleware", "Middleware", "Startup", "Startup"]);
  expect(roles("app/x/page-client.tsx", "app/_lib/page.tsx", "app/x/robots.ts", "app/page.d.ts", "app/page.mts", "app/constructor.ts", "lib/page.tsx", "src/app/page.tsx", "lib/middleware.ts")).toEqual(Array(9).fill(undefined));
  // The app in `web` has its code in `src`, with both kinds of router.
  expect(roles("web/src/app/page.tsx", "web/src/pages/index.tsx", "web/src/pages/a/[id].tsx", "web/src/pages/api/a.ts", "web/src/pages/_app.tsx", "web/src/pages/a/_app.tsx", "web/src/middleware.ts"))
    .toEqual(["Page", "Page", "Page", "Endpoint", "View", "Page", "Middleware"]);
  expect(roles("web/app/page.tsx", "web/middleware.ts", "website/app/page.tsx", "web/src/pages/env.d.ts")).toEqual(Array(4).fill(undefined));
  // With both, `src` does not count.
  const both = new NextApps([""], new Set(["pages", "src/app"]));
  expect([both.role("pages/a.tsx"), both.role("src/app/page.tsx")]).toEqual(["Page", undefined]);
});

test("a script that runs next makes a package an app", () => {
  const runsNext = (script: string) => parseManifest(JSON.stringify({ scripts: { x: script } })).runsNext;
  expect(["next dev", "next", "a && next build", "NODE_ENV=x next start -p 1"].map(runsNext)).toEqual(Array(4).fill(true));
  expect(["next-sitemap", "my-next build", "echo next steps", "nextjs dev", "vite"].map(runsNext)).toEqual(Array(5).fill(false));
  expect(parseManifest(`{"scripts":null}`).runsNext).toBe(false);
});

test("files that are called alike carry their folder in their name, not in their ID", async () => {
  const page = "export default function Page() { return null; }";
  const model = await exportModel(temp.project({
    "package.json": `{"name":"p","scripts":{"dev":"next dev"}}`,
    "app/page.tsx": page, "app/(shop)/orders/[id]/page.tsx": page, "app/orders/page.test.tsx": "import Page from '../page'; Page();", "app/orders/list.tsx": page,
    "app/[lang]/layout.tsx": page, "app/@side/default.tsx": page, "middleware.ts": page, "index.ts": page, "lib/index.ts": page, "lib/page.tsx": page, "pages/cart.test.tsx": page,
  }));
  expect(named(model)).toEqual({
    "app/page.tsx": "Page: app · page", "app/(shop)/orders/[id]/page.tsx": "Page: orders/[id] · page", "app/orders/page.test.tsx": "page.test", "app/orders/list.tsx": "list",
    "app/[lang]/layout.tsx": "View: app/[lang] · layout", "app/@side/default.tsx": "View: app/@side · default", "middleware.ts": "Middleware: middleware",
    "index.ts": "index", "lib/index.ts": "lib · index", "lib/page.tsx": "page", "pages/cart.test.tsx": "cart.test",
  });
  expect(model.types.map(t => t.id)).toContain("t:p|app/(shop)/orders/[id]/page");
  expect(model.types.find(t => t.role)!.role!.source).toBe("rule");
  expect(model.analyses.roles.values).toEqual([{ value: "Middleware", types: 1 }, { value: "Page", types: 2 }, { value: "View", types: 2 }]);
  expect(model.analyses.roles.rules.map(r => r.value)).toEqual(["Page", "View", "Endpoint", "Middleware", "Startup"]);
});

test("without Next.js a page is a file like any other; next.config tells", async () => {
  const files = { "package.json": `{"name":"p","dependencies":{"next":"1"}}`, "site/app/page.tsx": "export default () => null;" };
  expect(named(await exportModel(temp.project(files, "one")))).toEqual({ "site/app/page.tsx": "page" });
  const root = temp.project({ ...files, "site/next.config.mjs": "throw new Error('never run');" }, "two");
  expect(named(await exportModel(root))["site/app/page.tsx"]).toBe("Page: app · page");
  const inSource = temp.project({ "package.json": files["package.json"], "next.config.js": "", "src/app/page.tsx": files["site/app/page.tsx"] }, "three");
  expect(named(await exportModel(inSource))["src/app/page.tsx"]).toMatch(/^Page: /);
  // The same when only a part of the app is opened.
  expect(named(await exportModel(`${root}/site/app`))).toEqual({ "page.tsx": "Page: app · page" });
});

test("a page that only passes on is in the model, and leads to what it passes on", async () => {
  const model = await exportModel(temp.project({
    "package.json": `{"name":"p","scripts":{"dev":"next dev"}}`, "ui/cart.tsx": "export function Cart() { return null; }\nexport const metadata = 1;",
    "app/cart/page.tsx": "export { Cart as default, metadata } from '../../ui/cart';", "app/api/route.ts": "import { GET } from '../../ui/all'; export { GET };",
    "ui/all.ts": "export * from './get';", "ui/get.ts": "export const GET = () => 1;",
  }));
  expect(modules(model).map(t => t.qualifiedName)).toEqual(["p|app/api/route", "p|app/cart/page", "p|ui/cart", "p|ui/get"]);
  expect(model.edges).toEqual([
    { from: "t:p|app/api/route", to: "t:p|ui/get", kind: "use", count: 1 },
    { from: "t:p|app/cart/page", to: "t:p|ui/cart", kind: "use", count: 2 },
  ]);
});
