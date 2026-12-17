# How TypeScript and JavaScript become a model

Mapping version 1, **draft**: until EcmaScope 0.1.0 these rules may change without a new number. From then on the same
code keeps its IDs, unless a new mapping version says otherwise. Every model names the version it was made by in
`source.mappingVersion`.

The format of the model is [`codecivitas.model/0.1`](https://github.com/gregordadera/CodeCivitas/blob/main/schema/README.md).
This page says how EcmaScope fills it. Examples are from the project in `test/fixtures/shop`.

## What is read

You name a folder, a `package.json` or a `tsconfig.json`.

| Entry | Stands for |
|---|---|
| a folder | every source file in it |
| a `package.json` | its package; if it declares a workspace, all packages of the workspace |
| a `tsconfig.json` | the files it covers in its folder, with those of its `references` |

Paths in the model count from the folder of the entry, and none leads out of it: a reader takes the files of the model
from that folder only. So a tsconfig named as the entry leaves out the files it covers outside its folder, through
`include` or `references`, and `warnings` names them; name the folder above it to have them. A package whose
`package.json` lies above the entry, as when the entry is a folder or a tsconfig inside the package, has the path `.`:
the entry stands for what of it is read. IDs do not depend on the entry: a package opened alone has the IDs it has in
its repository.

Source files end in `.ts .tsx .js .jsx .mts .cts .mjs .cjs .vue`. Not read are:

- what `.gitignore` files of the repository leave out. Files that Git tracks nevertheless are left out too, because
  EcmaScope does not ask Git;
- folders of installed packages and caches (`node_modules`, `.next` and the like), and
  the `outDir` and `declarationDir` of a `tsconfig*.json` next to a `package.json`, unless they hold TypeScript;
- `dist`, `build` and `coverage` folders without TypeScript in them: their JavaScript and declarations are taken for what a
  build or a test run wrote.
  With TypeScript in them, as build scripts often are, they are read like any other folder. A `package.json` in them begins
  no package, unless a workspace names the folder;
- folders with a repository of their own, links, and files larger than 2 MB;
- minified JavaScript: `*.min.js`, or more than 5,000 characters with over 500 in an average line;
- source files beyond the first 50,000, in the order of their paths;
- `.svelte` and `.astro` files.

Of a `.vue` file its scripts and its template are read; a template in another language than HTML (`lang="pug"`) or in
another file (`<template src>`) is not, and `warnings` names it. Styles and blocks of their own are not read. See [Vue](#vue).

The template file of an Angular component (`templateUrl`) is read with its `.ts` file, when it ends in `.html`, `.htm` or
`.svg`, lies inside the folder of the entry after links are followed, and is no larger than 2 MB. Any other is named in
`warnings` with its reason. See [Angular](#angular).

Except for the first two, what was left out is counted in `warnings`; so are `dist`, `build` and `coverage` folders that no
tsconfig names as its output. `warnings` also say when the entry covers no source file at all, as a tsconfig with
`"files": []` and no `references` does, and which packages of a workspace hold none.

## Packages

A project of the model is an npm package.

- Where a workspace is declared (`workspaces` in `package.json`, `packages` in `pnpm-workspace.yaml`), its root and its
  members are the packages. Any other `package.json` in it, of an example or a test, begins none: its files belong to the
  package around them. Name its folder as the entry and it is a package of its own.
- Without a workspace every `package.json` begins a package, except one that has neither a name nor dependencies nor
  scripts. Such a file only tells Node.js how to load the files beside it.
- Files that belong to no `package.json` form a package named after the root, `.`.

A package's `language` is `typescript` when someone wrote TypeScript in it, at least one `.ts`, `.tsx`, `.mts` or `.cts`
file that is no declaration file, and when it holds declaration files alone. JavaScript with declaration files beside it,
written by hand or made by a tool, is `javascript`.

Test files are a project of their own, `<package>.test`, with `isTest: true`. A file is a test when its name ends in
`.test.*`, `.spec.*` or `.stories.*`, when it lies in a folder `test`, `tests`, `e2e` or `__tests__` of its package, or when a
tsconfig made for tests (`tsconfig.test.json`, `tsconfig.spec.json`, `tsconfig.vitest.json` and the like) covers it and none
of the others beside it does. IDs of types and members do not say so: they name the package itself.

## What becomes what

| Code | In the model |
|---|---|
| a source file | a type: `class`, `nativeKind: "module"`, `static`. Its functions, constants and variables are its members |
| a file that only passes on what others export | nothing, unless it has a [role](#react-and-nextjs): an address is one all the same. Then it has a `use` of what it passes on |
| class, interface, enum | a type of that kind |
| type alias | `interface`, `nativeKind: "type alias"`; with members when it is written as `{ … }` |
| namespace, `declare module`, `declare global` | `class`, `nativeKind: "namespace"`, `static`; types in it have it as `outer` |
| object with code as the value of a constant or of `export default` | `class`, `nativeKind: "object"`, `static`, see [objects](#objects) |
| function; constant that holds a function | `method`, `nativeKind: "function"` |
| constant that holds a class | a class with the name of the constant |
| constant or property of a class made by a call that gives back a function, such as `memo(…)` | the same, see [React and Next.js](#react-and-nextjs) |
| any other constant or variable | `field`, `nativeKind: "constant"` or `"variable"` |
| names taken apart, `const { a, b } = …` | a field each |
| code that runs when the file is loaded | one method `~top`, `nativeKind: "module body"`. A directive such as `"use client"` is none |
| property of a class that holds a function; property of an interface with a function type | `method` |
| accessors | one `property` for `get` and `set` |
| code inside a function | part of that function, never a node of its own |

`ns` is the folder in the package, with dots: `src.orders`. A dot in the name of a folder becomes `_`.

**Access.** What a package offers to others is `public`: everything that can be reached from the files its `exports`,
`main` or `types` name; without them from `index`, `src/index` or `src/main`. Of a class, namespace or object that is
offered, its visible parts are too. Any other export is `internal`, as visible in the package; not exported is `private`. Members of a class keep what
is written, `#name` is `private`.

**Lines.** They count from 1, as an editor shows them. `loc` counts the lines that hold code, without blank lines and
comments. The module counts the lines of its own members; types in the file are counted on their own.

**Complexity** is 1 plus the decisions in the code: `if`, loops, `case`, `catch`, `?:`, `&&`, `||`, `??` and their
assignments. It is absent where there is no code to measure.

**Signatures** have neither body, decorators nor comments, and leave out the value of a constant: it may be a secret, and
models are shared. Default values of parameters and the values of an enum stay.

### Objects

In JavaScript a service is often an object, not a class: `export const userService = { load() {}, save: async () => {} }`.
Such an object is a type, as a namespace is: `class`, `nativeKind: "object"`, `static`. That holds for an object that is

- the value of a `const` at the top of a module, exported or not, also inside `as const`, `satisfies`, `as`, `<T>`,
  `Object.freeze(…)` and brackets, or the value of `export default`;
- and holds code: at least one entry is a method, a getter or setter, an arrow function or a function expression written in
  place. A loader is none: `() => import("./page")`, also with `.then(m => m.Page)` after it, names a module to load, as an
  import does. A table of loaders, such as one of routes, stays a field and uses each module it loads. With a parameter or a
  body of statements a loader is code again.

What it holds:

- Its code entries are its members, all `(static)`: methods and functions `method`, a getter and a setter one `property`.
  Their lines and complexity are their own, not those of the object; their access is `public`, as anyone who sees the
  object can call them.
- Data is no member: who reads `userService.base` uses the object. An entry that only names something, `{ load }`,
  `{ load: loadUser }` or `{ get: http.get }`, is none either. It leads there when what it names stays: a function, a
  class, a namespace or module (`{ strings }` with `import * as strings`), or an object with code at the top of a module,
  which is a type of its own ([relations](#relations)). Any other value is only what the object starts with, and code may
  change it: with `{ state: initial }` and `const initial = 0`, or `{ state: State.Initial }`, reading `store.state` uses
  the object. What cannot be known counts as staying: a name from a package that is not installed, or a value of type
  `any`, as `const selectA = createSelector(…)` when the package of `createSelector` is missing. An object written there
  decides by itself, whatever its declared type: `const loose: any = { size: 1 }` is data, and with `sel = { loose }`
  reading `sel.loose` uses `sel`. Nor is what a spread brings: `{ ...base, load() {} }` holds `load` only, and what comes from `base` leads
  there.
- A type of the same name, `export type Service = typeof Service`, or an interface beside it, is one node with the object,
  as a class is with a namespace. The members of the object carry `(static)`, those of the interface do not.

An object of data only stays what it was, a `field`; so do objects in a `let`, `var` or `using`, inside another object, inside a
function or a namespace, and those that a call makes. Their IDs do not change.

What an object names still leads there when it holds no code, as long as it stands where a type could: with
`export const api = { load, save: saveUser, limit: 3 }`, `api.load()` calls `load` and `api.save()` calls `saveUser`, while
reading `api.limit` uses the field `api`, as reading an entry that names a value does. What a `let` or `var` holds can be replaced, so a call through it stays a call of the
object.

`module.exports = { load() {} }` in JavaScript exports `load` as `exports.load = function () {}` does: its code entries are
functions of the module, `m:…#load`, and there is no `~export`. Data in it is no member; reading it uses the module.
`export = { load() {} }` in TypeScript is the same. Without code either stays `~export`.

`export default { fetch() {} }` is the type `default`. A component written for the options API of Vue in a `.ts` or `.js`
file follows the same rule: `data()` and `mounted()` are members, what `methods: { … }` holds is not, as in any object
inside an object. In a `.vue` file the component is the module instead; see [Vue](#vue).

## React and Next.js

**Wrapped functions.** Without installed packages nobody knows what `memo(…)` gives back. So the form of the code decides,
and the model is the same with and without them. A constant is a function when its value is

- a call of `memo`, `forwardRef`, `observer`, `lazy`, `dynamic`, `defineAsyncComponent`, `cva`, `withProps` or `withRef`, or
  anything that starts with `styled`;
- a call of `cache`, `memoize`, `connect`, `debounce…`, `throttle…` or `with…` that is given a function or a component:
  `withAuth(async request => …)`, `connect(state)(Menu)`, but not `withDefaults(options)`;
- `Object.assign(…)` around one of these or a function;
- any call that is given a function, when the constant is called like a hook: `const useCart = create(set => …)`;
- any call, in a file that starts with `"use server"` and exports the constant.

Complexity and lines are those of the whole value.

**Roles.** No code of the project calls the page of a Next.js app: Next.js does, because of its place and name. Such a file
has a `role` with the source `rule`.

| Role | File |
|---|---|
| `Page` | `page` in `app`; any file in `pages` |
| `View` | `layout`, `template`, `loading`, `default`, `error`, `global-error`, `not-found`, `global-not-found`, `forbidden`, `unauthorized` in `app`; `_app`, `_document`, `_error`, `404`, `500` in `pages` |
| `Endpoint` | `route`, `sitemap`, `robots`, `manifest`, `icon`, `apple-icon`, `opengraph-image`, `twitter-image` in `app`; any file in `pages/api` |
| `Middleware` | `middleware` or `proxy` beside `app` or `pages` |
| `Startup` | `instrumentation`, `instrumentation-client` beside `app` or `pages` |

An app is a folder with a `next.config` file or with a `package.json` whose scripts run `next`. Its `app` and `pages` lie in it,
or else in its `src`. Folders in `app` that start with `_` hold no pages, and tests have no role. `next.config` is code and is
not run: `pageExtensions` and routes it adds are not seen.

**Names.** A hundred files can be called `page`. The `name` of a file with a role, and of every `index`, carries its folder:
`blog · page`, `lib · index`. A folder that only holds a place open comes with those above it, up to one that has a name of its
own: `orders/[id] · page`. IDs and `qualifiedName` do not change.

## Angular

Templates of Angular components are read with the template parser of `@angular/compiler`, at a fixed version that comes
with EcmaScope, never the one a project installs. Only the parser runs: no compiler of Angular, no type check of templates.
`angular.json`, its builders and `angularCompilerOptions` are not read; the parser has fixed options, with blocks (`@if`,
`@for`, `@defer`) and `@let` on. A project without `@angular/core` in a file never loads the parser.

A class is a component, directive or pipe when a decorator imported from `@angular/core` says so. Its `selector`, the `name`
of a pipe and the aliases of inputs and outputs count as written text only; one from a constant is named in `warnings`, and
templates are not matched to it.

| Code | In the model |
|---|---|
| a class with `@Component` and a template | the type as before, and a member `~template`: `method`, `nativeKind: "template"`, `private`, not static |
| `templateUrl: "./x.component.html"` | the file is a second entry in the type's `files`, after the `.ts` file; `~template` points to it with `file`, from its first line to its last |
| `template: "…"` in the `.ts` file | `~template` has the lines of the text in the `.ts` file; no second file |
| an element or attribute that fits the selector of a component or directive of the project | `call` from `~template` to the type of that class, as a JSX element is |
| `value \| money` with a pipe of the project | `call` from `~template` to the type of the pipe |
| a name in an expression that is a member of the component: `(click)="save()"`, `{{ total }}`, `@if (busy())` | `call` when it is called, else `use`, from `~template` to the member; inherited members too |
| further steps, as long as the type is known: `order.customer.name` | `use` of each property, as in code |
| `[order]="o"`, `(saved)="…"` on a component of the project | `use` of the member of that class, also through an alias written as text |
| a component that a route names | role `Page`, source `fact` |
| the component an app starts with: `bootstrapApplication(X)`, `bootstrap: [X]` in an `@NgModule` | role `View`, source `fact` |

`complexity` of `~template` is 1 and one more for each branch: `@if` and `@else if`, `@for`, `@case`, `@defer`, `*ngIf`,
`*ngFor`, `*ngSwitchCase`, `a ? b : c`, `&&`, `||` and `??`. `loc` counts the lines of the template that hold more than blanks.
Errors the parser reports count as syntax errors of the `.ts` file. A changed template file changes `revision`, and also
`buildInputs`, which is taken without the compiler: it counts every `.html`, `.htm` and `.svg` file below a `package.json`
that names `@angular/core`, a template or not; of one larger than 2 MB, which is never read as a template, only that it is
there. Such a file elsewhere changes neither.

**Matching.** An element is matched by its name and attributes, bound ones and those of a `*` attribute included, against the
selectors of all components and directives of the project, as Angular's own selector matcher does. When more than one class
fits, the classes the component sees decide: those in the `imports` of its decorator, through arrays, constants and
`@NgModule` `exports` up to five steps, or, for a component in the `declarations` of a module, what that module declares
and imports. When still more than one fits, there is no relation; `warnings` count it.

**Names.** A name is the template's own when the template declares it: `#ref`, `@let`, `let-` of an `ng-template`, the item
of `@for` with `$index` and its kin, `as` of `@if`, `$event`. Such names and what is reached through them have no relation.
Every other name is looked for on the class of the component, with the type checker.

**Roles.** An object with a written `path` and `component: X`, or `loadComponent: () => import("…").then(m => m.X)` (also
`m.default`, an import alone and `(await import("…")).X`), in a file that imports from `@angular/router`, makes `X` a `Page`.
`loadChildren` loads routes, not a page, and gives no role. A role the code gives comes before a rule of Next.js;
`@ai role="…"` comes before both.

`warnings` sum up what templates name: elements, directives, pipes and names, each by whether it leads into the project,
fits more than one class, or leads to nothing that could be found; what no template names has no line. A project without
templates has no such lines.

## Vue

A `.vue` file is read with the tools of Vue's own language server (`@vue/language-core`, at a fixed
version that comes with EcmaScope), never with those a project installs. They turn the file into code the compiler reads;
everything in the model counts in the `.vue` file itself, lines included. Their options are fixed: `vueCompilerOptions` of a
tsconfig is not read, so no plugin named there is loaded, and nothing in `vite.config`, `vue.config` or `nuxt.config` runs.

| In the `.vue` file | In the model |
|---|---|
| the file | a module like any source file: `class`, `nativeKind: "module"`, `static`. Its name keeps `.vue`: `t:<package>\|src/OrderList.vue` |
| `<script setup>` | its functions, constants and variables are members of the module, by the rules for any file; classes, interfaces and aliases in it are types; code that runs at setup is `~top` |
| `<script>` beside `<script setup>` | the same; both blocks are one module |
| `<script>` with `export default { … }`, `defineComponent({ … })` or `Vue.extend({ … })` (options API) | **the component is the module**, and there is no type `default`. Members of the module are the entries with code at the top (`data`, `setup`, `render`, `mounted` and the other hooks) and the entries with code in `methods` and `computed`. Everything else in the object, `watch` included, belongs to the module itself |
| `<template>` | a member `~template`: `method`, `nativeKind: "template"`, `private`, with the lines of its content in the `.vue` file |
| `<UserCard />` or `<user-card />` in the template | `call` from `~template` to what the name leads to: for an imported `.vue` file, its module |
| `@click="save"`, `{{ total }}`, `v-if="busy"`, `:order="o"`, `v-model="text"` | `call` or `use` from `~template` to the member, as in code; `@click="save()"` and `{{ total() }}` are calls |
| `v-focus` with a directive of its own (`vFocus` in the script, or imported) | `use` of its declaration; an object is a type of the module, so the module uses it |
| `<component :is="view">` | `use` of `view` |
| `defineProps`, `defineEmits` and the other macros | lead out of the project, as a call of a library does |
| `<script src="./x.ts">` | the block is an import: `use` of the module `x` |
| `<style>` and blocks of their own | nothing |

`complexity` of `~template` is 1 and one more for each `v-if`, `v-else-if` and `v-for`, and for each `?:`, `&&`, `||` and
`??` in its expressions. Errors in a template or a script count as syntax errors of the file.

**Names.** A name the template declares itself, the variables of `v-for` and the properties of a slot (`v-slot="{ item }"`),
has no relation. Any other name is what the scripts mean by it, found by the compiler. Without `vue` installed a component
written with options has no types: then `this.save` and `save` in its template lead to the member `save` by its name, and an
element to what its `components` option names.

**Imports.** `import Card from "./Card.vue"` in a `.ts` file is a `use` of the module of `Card.vue`. A function in
`<script setup>` cannot be imported, because Vue does not export it; a `.ts` file that tries leads nowhere. A
`declare module "*.vue"` beside the real files does not stand in for them. An import of a `.vue` that is not there is named in
`warnings`.

**Counted.** `warnings` sum up what Vue templates name: elements by whether they lead to a component of the project, of a
library, or to nothing that could be found, such as one registered globally; directives with `v-` that Vue does not know
and that lead nowhere; names in expressions as for Angular. A package with Vue files that names `vue` below version 3 gets
a line, since its templates are read as those of Vue 3. A project with Nuxt, by a `nuxt` dependency or a `nuxt.config`
file, gets a line that Nuxt's own imports of components, composables and utilities are not followed, with the number of
elements that lead nowhere.

**Not covered:** components and directives registered globally (`app.component`, `app.directive`) or by a framework or a
plugin of the build (Nuxt, `unplugin-vue-components`), `provide` and `inject`, the way from the content of a slot to the
component that declares it, a `ref` written as a string (`ref="button"` has no relation to `const button`), and roles: pages of Vue Router or Nuxt are not recognized. Vue 2 is read as if it were Vue 3.

## Relations

| Code | Relation |
|---|---|
| call of a function or method, `new X()`, `super()`, a tagged template, a decorator, a JSX element such as `<Cart />` | `call` |
| `extends` and `implements` as written | `inherit`. A class that merely fits an interface has no relation to it |
| any other name, in code or in a type | `use` |
| a property that is read, filled (`{ total: 1 }`, `<Row order={o} />`) or taken apart (`const { total } = order`) | `use` of the property |
| `import "./polyfill"`, `import("./page")`, `require("./x")` inside code | `use` of the module |
| every other `import` or `export … from` line, and `const x = require("./x")` at the top of a JavaScript file | nothing: what is imported counts where it is used |

`edges` hold them between types, `memberEdgesCompact` between members, each with the number of places in the code.

- **From** is the innermost declaration around the name. Code inside a function belongs to the function, code that runs with
  the file to the module. A relation of a declaration to itself is left out, and so is one between members of a type in
  `edges`.
- **To** is the declaration itself, however many files pass it on, also behind `module.exports = { Cart }`. `new Cart()` and
  `super()` lead to the constructor, if one is written. What a function holds inside leads to that function, and what an
  object holds that is no [type](#objects) to that object: `make().go()` is a call of `make`, `config.ports.http` a use of
  `config`, `api.deep.put()` a call of `api`.
- `Cart.empty()` is one relation, the call of `empty`, and not a use of `Cart` as well. So is `userService.load()`, also
  when the object only names `load`, as `{ load }` or `{ load: users.load }`: then it is the call of that function, as
  it leads to whatever else an entry names that [stays](#objects). Where that function lies outside, in a library or
  a package that is not installed, the object is what the code is seen to use: `Icons.logo` with `logo: Command` from an icon
  package is a use of `Icons`. What a spread brings is a use of the object as well, as a static method is of the class that
  inherits it.
- A property of `A | B` leads to both; in an object that is written for such a type, to the variants it fits.
- In JavaScript the types in JSDoc comments count. Comments in TypeScript do not.
- What lies in libraries is left out, also where the project adds to a type of a library.

**Where an import leads.** Each file is read with the options of the nearest tsconfig that covers it; one that none covers,
as tests often are, with those of the nearest one. A tsconfig named as the entry is the exception: the files it covers are
read with its options, as `tsc -p` reads them, even where a tsconfig nearer to a file would say otherwise. An editor takes
the nearest one; the entry says which build you mean. The name of a package of the same repository leads to its source, also
when its `package.json` points to built files: `./dist/esm/cart.js` is looked for in `src/cart.ts` and beside it. An alias
that this package declares for itself in its own tsconfig (`"@/strings"` in `paths`) still leads there when another
package's program reads the file. A tsconfig can extend one of such a package: `"extends": "@example/tsconfig/base.json"`.
Nothing has to be installed or built for that.

**What is missing.** Every call is counted once, by where it leads:

| Kind | Relation |
|---|---|
| to a declaration of the project | `call` |
| into a library or the runtime (`fetch`, `Array.map`, an installed package) | none: libraries are left out |
| of a parameter, or of a function declared inside another (`callback()`, `inner()`) | none: it stays inside the function around it |
| on a value of type `any` or `unknown` | none |
| of an import that leads nowhere: a package that is not installed, a file that is not there, an alias that only a bundler knows | none |
| by a name computed at run time, `handlers[name]()` | none |
| of what another call returns, `make()()` | none |

`warnings` give the share of each of the last four and of the calls that stay inside a function, and name the packages that
are missing. With installed packages almost every call finds its target; without them, in our samples, between a third and
four fifths of the calls had none, most of them calls into those packages. IDs are the same either way. A call through an
interface leads to the interface, not to the classes behind it.

**Forms that are followed.** Each has a test of its own (`REFERENCES` in `test/cases.ts`): calls and `new`; `typeof x`
and `keyof typeof x`; `satisfies`, `as` and `<T>x`; `obj["name"]` and `T["name"]`; merged declarations; module augmentation
(a property added by `declare module "./a"` leads to that block); getters and setters; dynamic `import()` and what is taken
from it; JSX with spread; decorators, with and without arguments; `export * from` and `export * as`; default exports, also
passed on; `super` and `super.run()`; computed keys and default values of parameters; `import x = require()` and
`export =`; members of enums, also of a `const enum`; types in template literal types, constraints and type guards; a
function passed on without a call, which is a `use`; class expressions.

Further controls (`CONTROLS` in `test/cases.ts`) hold what the reference forms leave open. In `handlers[key]()` the key is
a `use`; when its type is a set of written strings, `"save" | "load"`, the call leads to each of these properties. When two
`export *` lines pass on the same name, the name leads where the compiler takes it from, the first of them. Calls of `this`
inside static members, fields and arrow functions, through `!`, `as` or `satisfies`, on `(await load())`, of a default
import, and of a method that a class inherits or overrides each have their own test. So does every rule for
[objects](#objects) (`OBJECTS` in `test/cases.ts`); `this.save()` in a method of an object leads to `save`.

**Not covered:**

- a property that JavaScript code sets with `this.items = []` is no member of the class: using it leads to the method that
  sets it, usually the constructor;
- what an object holds that does not stand where a [type](#objects) could, inside another object, a function or a `let`:
  `api.deep.put()` is a call of `api`, as above; so is a call of an entry that names a function by more than names,
  `{ get: this.get }` or `{ get: http.get.bind(http) }`;
- a call through an interface or an abstract method leads there, not to the classes that implement it; which one runs is
  only known when the program runs;
- `obj[key]` with a key that is neither written as a string nor of a type that is a set of written strings;
- module names in strings that no `import` or `require` reads: `jest.mock("./cart")`, `new Worker("./worker.js")`, the
  paths in `/// <reference path="…" />`;
- code that the compiler does not see as such: `eval`, `new Function("…")`, strings in templates of frameworks other than
  Angular and Vue;
- in Angular templates: variables the template declares and what is reached through them (the type of `o` in
  `@for (o of orders)` is not followed), `host` and `hostDirectives`, elements, directives and pipes of libraries, and
  components created at run time with `ViewContainerRef.createComponent`.

Scripts, files without any import or export, share their names for the compiler. A name that such a file declares itself
always means its own. A name that more than ten other scripts declare leads nowhere: in a folder of examples or tests they
have nothing to do with each other. In `App.Cart` the name of the namespace does not count, whatever files it is spread over;
a value of the same name does, when what follows belongs to the value.

## Notes, signs and summaries

**Notes of the author.** A comment line with `@ai` and `key="value"` pairs, in the comment directly above a declaration
(no blank line between) or between its decorators, also as a line of its JSDoc comment:

```ts
// @ai keep="Loaded by the plugin host"
export function activate() {}

/**
 * Parses the order file.
 * @ai caution="Format is shared with the backend" role="parser"
 */
export class OrderParser {}
```

- `keep` (kept on purpose) and `caution` (change with care) become `notes` with `form: "comment"`, the value as `text`.
- Every other key becomes `aiTags`, as written. The keys are those AICB reads, so that one spelling serves C# and
  TypeScript: `analyses.notes.aiTags` lists them for types and for members; others are not read. `importance` counts as
  `priority`.
- `role` on a type gives it that role with `source: "explicit"`, before any rule. `none`, `null` or `empty` say on purpose
  that it has none: then no rule gives one either, and the type carries `roleExplicitlyNone: true`.
- `analyses.notes.syntax` holds an example and a pattern for one line per kind, the same pattern EcmaScope looks for. A
  tool that writes a note can check with it that the next model will see it. Only comments count: a matching line in a
  string, in a body or behind code is no note. Keys are lower case, values stand in double quotes, and one `@ai` line holds
  all its keys.

**What the code says already** is read as notes of the same kind (notes version 2):

| In the code | Note |
|---|---|
| `@deprecated` in the JSDoc comment above | `obsolete`, `form: "attribute"`, `via: "@deprecated"`, the text after it, up to a blank line or the next tag |
| `@public` in the JSDoc comment above (Knip, API Extractor) | `keep`, `form: "attribute"`, `via: "@public"` |
| `eslint-disable-next-line` for `no-unused-vars` or `@typescript-eslint/no-unused-vars`, directly above (a plain `eslint-disable` holds for the rest of the file, not for one declaration, and is no note) | `keep`, `form: "suppression"`, `via` the rule, the text after `--` |
| a comment line that starts with `TODO`, `FIXME` or `HACK` in capitals, anywhere | `task`, `form: "comment"`, `via` the word, the text after it; on the innermost declaration around it, else on the module |

A rule that is turned off for a whole file is not read as a note.

**Summaries.** `summary` is the first sentence of the JSDoc comment (`/** … */`) directly above a declaration, up to its
first tag, as plain text; `{@link Cart | the cart}` becomes `the cart`. At most 300 characters. Enum members, index
signatures and modules have none. `analyses.summaries` counts how many types and members carry one.

**Generated code.** A file is `generated` when the comments before its first code say `@generated`, `auto-generated` or
`do not edit`, or when its name ends in `.generated.*`, `.g.ts` or `.g.tsx`, or it lies in a folder `__generated__`.
Its entry in `files` says so, and every type declared only in such files is `generated: true`. Nothing is run to find
out.

**Packages.** A project carries what its `package.json` says clearly, and nothing else:

| `package.json` | `outputKind` | `publicApi` |
|---|---|---|
| `bin`, or a script that runs `next dev`, `next start` or `next build` | `exe` | |
| `main`, `module`, `exports`, `types` or `typings` | `library` | |
| `"private": true` | | `internal`, `source: "explicit"` |
| a `name`, not private, with one of the fields above | | `external`, `source: "explicit"` |
| the tests of a package | `test` | |

Where a value comes from is always one of the words of the format: `fact`, `explicit`, `rule`, `inferred`.

## Outgoing HTTP calls

The part `httpCalls` lists the places in the code that send an HTTP request, in `analyses.httpCalls`. The command line
writes it; `export_model` writes it when `include` names it. The calls are read in every analysis, and the revision is
the same whether the part is asked for or not. Nothing of the project runs: a constant is read, never computed.

One entry per place, at the line where verb and address are named:

| Field | What it holds |
|---|---|
| `client` | `fetch`, `xhr`, `httpClient` (Angular), `axios`, `ky`, `ofetch`, or `generated` in a generated file, before the others |
| `verb` or `verbExpression` | the verb in capitals, also the default (`fetch(url)` is `GET`); else the source text |
| `path` or `pathExpression` | the fixed parts joined, the rest as `${expression}`; the source text when nothing is fixed |
| `baseKnown: false` | something can stand before the address that was not followed |
| `member`, `type` | the IDs of the declaration around it and of its type, where the model has them |
| `file`, `line` | the file as everywhere in the model and the line the request is sent from |

Never both `verb` and `verbExpression`, never both `path` and `pathExpression`. `operationId` is not written: no
generated client we looked at says it in a form that can be read.

**A client is known by where its name comes from, never by the name alone,** and never by a type from an installed
package: the result is the same with and without `node_modules`. A function of the project called `fetch` or a class of
its own with a method `get` gives no entry.

| `client` | Known by |
|---|---|
| `fetch` | `fetch`, `window.fetch`, `globalThis.fetch`, `self.fetch` with no declaration in the project, no parameter and no local function of that name; `fetch(new Request(url, init))` reads the request |
| `xhr` | `.open(verb, address)` on a value declared as `new XMLHttpRequest()`; the entry stands at `open` |
| `httpClient` | `get`, `post`, `put`, `patch`, `delete`, `head`, `options` or `request` on a value whose written type is `HttpClient` from `@angular/common/http` (a parameter of the constructor, a property) or that starts as `inject(HttpClient)`; `request(method, url)` and `request(new HttpRequest(method, url))` |
| `axios` | the default import or `require` of `axios`: `axios(…)`, `axios.get(…)`, `axios.request({ … })`, `postForm` and its kin; and a value made with `axios.create(…)`, also in another file |
| `ky`, `ofetch` | the same through the import of `ky` and of `ofetch` (`ofetch`, `$fetch`), with `ky.create`, `ky.extend` and `ofetch.create`; `ofetch.raw` |
| `generated` | one of the forms above in a generated file (see "Generated code"), and the form of hey-api: `client.get({ url: "/x/{id}" })` |

**The address.**

- Texts, templates and `+` give the fixed parts; what lies between stays `${expression}` as written.
- A constant is put in when it is declared with `const` at the top of a module of the project and its value is a text or
  again such a template, at most three levels deep. Properties of objects (`environment.apiUrl`), parameters and fields
  stay placeholders: their value can change from build to build.
- A local constant is followed: `const url = …; return this.http.post(url, …)`.
- An address builder: when the address is a call of a function of the project with exactly one argument, a text or a
  template with a `/` in its fixed part, that argument is the path, with `baseKnown: false`.
- A generated client in the form of NSwag: a variable of a generated file, set once from texts, then only changed by
  `url_ = url_.replace("{id}", …)` and by appending after a `?`. Its start up to the `?` is the path; `{id}` stays.
- A client object with a fixed base (`baseURL`, `prefixUrl`, `prefix`) puts it in front of an address without a host of
  its own.

**`baseKnown: false`, when in doubt.** An address that looks whole and is not does more harm than a gap. It stands where
the address starts with a placeholder; the client object has a base that is no fixed text; an interceptor for requests
is registered on that object or on `axios` itself (`interceptors.request.use`); the client is `httpClient` and the
program names `HTTP_INTERCEPTORS` or `withInterceptors(`; the client is `generated` and the path has no scheme; an
address builder or a wrapper is involved.

**Wrappers, one stage.** A function or method of the project whose body sends exactly one request, whose address is a
parameter of its own, unchanged or handed to an address builder, and whose verb is fixed or a parameter as well, is a
wrapper. Each call of it is an entry: the client of the request in its body, the verb from the wrapper or from the
argument, the address from the argument, always `baseKnown: false`. The request in the body stays an entry with the
address as an expression; its callers stand for it. A function that makes no call but one of a wrapper, and hands its
own parameters on to it, counts as the same wrapper:

```ts
class Http {
  request(method: string, url: string) { return this.client(url, { method }); }  // ky {method} {url}
  get(url: string) { return this.request("get", url); }                          // hands on: no entry
}
http.get("songs");                                                               // ky GET songs, baseKnown false
```

Further stages are not followed, and neither are wrappers that take verb and address in one object
(`request({ method, url })`). A function that sends two requests, or changes the address before it sends it, is no
wrapper.

**Nothing secret in the model.** User and password in an address (`https://user:pass@…`), the query and the anchor are
left out; texts inside an expression lose them the same way. An expression is at most 200 characters on one line, without
control characters. Headers, bodies and options are never written.

**Vue files** give entries from their scripts, `<script setup>` and the options API alike, with the `.vue` file, the
line in it and the member as everywhere in the file. A call written in the template, such as `@click="api.get('/x')"`, is
no entry: the tools turn the name of a value of the script into an expression of their own there.

**Test code** is left out: calls in test files and test projects are counted in `limits` and not listed.

**The list has a limit:** at most 5,000 entries, in the order of file and line. `total` and `byClient` count all of
them, `cap` names the limit. `"items": []` with `"total": 0` means: looked, found none.

**What is not seen** stands in `limits`, the same sentences in every model, with the numbers of calls in test code and of
files the compiler gave no relations (too large or too slow; then the warning says that their HTTP calls are missing
too): bases from configuration or run time, other libraries (`node-fetch`, `got`, `superagent`), WebSockets,
`EventSource`, `sendBeacon`, GraphQL, gRPC, tRPC and data hooks such as `useQuery`, and a query that a helper function
adds without a `?` in the fixed text, which stays a placeholder at the end of the path.

## IDs

```
p:<package>                          a package; its tests are p:<package>.test
t:<package>|<module>                 the module a file is
t:<package>|<module>#<Type>          a type; a nested one is <Outer>.<Inner>
m:<package>|<module>#<name>          a function, constant or variable of the module
m:<package>|<module>#<Type>.<name>   a member of a type; with (static) at the end when it is static
```

For example `t:@example/shop|src/orders/cart#Cart`, `m:@example/shop|src/orders/cart#Cart.empty(static)` and
`m:@example/shop|src/orders/pricing#calculateTotal`. `qualifiedName` of a type is its ID without the first two characters.

- **`<package>`** is the name in `package.json`. Without a name it is the folder, `./packages/tool`; when several packages
  share a name, all of them carry their folder: `tool@./packages/a`. Folders count from the root of the repository (the
  folder with `.git`; without one, the workspace). A name longer than npm allows, 214 characters, is none.
- **`<module>`** is the path of the file in its package, with `/`, without its extension. So `utils.js` can become
  `utils.ts`, and `a.js` with `a.d.ts` is one module in two files. Only a declaration file drops its `.d` as well: `a.d.js`
  is code, the module `a.d`. The path is in Unicode form NFC; `%`, `#` and `|` in it are
  written `%25`, `%23` and `%7C`. The first `|` therefore ends the package and the first `#` the module. Control characters and
  those that turn the direction of a text are written the same way, `%E2%80%AE`.
- **Names** are the written ones. Quotes are put in one form: `'plain'` is `plain`, `'dark-blue'` is `["dark-blue"]`.
  Computed names have no blanks: `[Symbol.iterator]`. Type parameters are not part of a name in an ID. Control characters are
  spelled out, `\u202e`. After 200 characters a name is cut, and ends in `…` and eight characters of its SHA-256.
- **`(static)`** stands on static members of a class and on everything a namespace or an object holds, not on members of
  an enum.
- **Without a name in the code:** `default` for `export default …`, `~export` for `export = …` and `module.exports = …`, `~top`
  for code of the module, `~call`, `~new` and `~index` for signatures of an interface, `~static` for the static block of a
  class, `~template` for the template of an Angular component. `exports.x = …` is `x`, and so is `x() {}` in `module.exports = { … }` and `export = { … }`. A declaration whose name is missing because of a syntax error is left out.
  `analyses.members.idForms` in the model names these forms too.

Several declarations of one name are one node: overloads, `get` and `set`, an interface in several blocks, a class with a
namespace, an object with a type. Their lines reach from the first to the last; `loc` and complexity add up. A type and any other
value of the same name are two nodes, `t:` and `m:`.

IDs come from the written text alone: no type is needed, and it makes no difference whether packages are installed.
Moving or renaming a file or a declaration changes its ID.
