# Security policy

## Reporting a vulnerability

Please **do not report security problems in a public issue.**

Use GitHub's private reporting instead: on the [Security tab](../../security) of this repository, choose
**Report a vulnerability**. Only you and the maintainer can see the report.

Please include what an attacker could do, the steps to reproduce it and the version you used (`ecmascope --version`).
You will get an answer within a week. Once a fix is out, the advisory is published, and you are credited if you wish.

## Supported versions

EcmaScope is a preview. Only the latest released version gets security fixes.

## What EcmaScope promises

EcmaScope reads projects that you, or your AI agent, may not trust: a repository just cloned, a dependency, a pull
request. Reading a project must not run it. This is what the code holds to, and where.

**No code of the project is run.**

- Nothing is installed and no script of the project runs: EcmaScope has no code that calls a package manager or a
  lifecycle script, and starts no program at all (see below).
- `package.json` and `tsconfig.json` are read as data. Configuration that is code (`next.config.js`, `vite.config.ts`,
  `angular.json` builders and the like) is never loaded.
- Plugins named in a `tsconfig.json` are removed before the compiler sees the options (`src/compiler/programs.ts`,
  the options of a program).
- The compiler is always the TypeScript that EcmaScope brings along, never one from the project's `node_modules`. The
  same holds for the parser of Angular templates. Both are found from EcmaScope's own folder (`MATES` and `readableFor`
  in `src/compiler/client.ts`).
- Environment variables that make Node.js load code (`NODE_OPTIONS` and every other `NODE_*`) are not passed on to the
  compiler process (`workerEnvironment` in `src/compiler/client.ts`). When they have already loaded a file of the
  project into EcmaScope itself, the command says so on start (`src/cli/run.ts`, with `src/cli/preload.ts`).

**The compiler process is locked in by Node.js.** The TypeScript compiler runs in a process of its own, started with
the Node.js permission model (`Compiler` and `workerPermissions` in `src/compiler/client.ts`):

- `--permission` with `--allow-fs-read` for three places only: the root of the project, EcmaScope's own code, and the
  folders of the compiler and the template parser. No `--allow-fs-write`, `--allow-child-process`, `--allow-worker`,
  `--allow-addons` or `--allow-wasi` is given, so Node.js refuses writing, starting programs, threads and native
  modules there, whatever code runs in it.
- `--disallow-code-generation-from-strings`: no `eval` and no `new Function` in that process.
- `--max-old-space-size`: a project that needs too much memory ends that process, not your machine.

**No other program is started.** The only process EcmaScope starts is its own compiler process (`fork` in
`src/compiler/client.ts`; the analysis itself runs in a thread of the same program, `src/session/thread.ts`). It does
not start Git, a shell, a package manager or a browser, and makes no network connection.

**Nothing outside the project is read.** The root is the repository the entry lies in; without one, the workspace,
the package or the folder you name (`surroundings` in `src/intake/project.ts`). To find that root, EcmaScope looks for
`.git`, `package.json` and `pnpm-workspace.yaml` in the folders above the entry, and reads nothing else there.

- The search for source files below the root follows no link (`src/intake/walk.ts`; the model names them in
  `warnings`), and every file the compiler asks for passes one check: inside the root, also behind a link (`Disk` in
  `src/compiler/disk.ts`). A `tsconfig.json` that
  points outside, through `extends`, `paths` or project references, does not widen it.
- Beyond this check in the code, Node.js itself keeps the compiler process from reading anything else (above).

**The model is written where you ask, and only a model is ever replaced.** Before any work, the place is checked
(`checkOutput` in `src/model/write.ts`): it must be a `.json` file; an existing file there is replaced only when it is
empty or a model itself, also behind a link. The model is written beside its place and moved there in one step, so a
reader never sees half a file. An agent chooses `outputPath`, and text in the analysed project may have misled it:
that is why nothing but a model is ever overwritten. No lock file is written, and nothing in the project.

**Besides the model, only the cache of analyses, in the cache folder of the user.** So that a server started anew has an
unchanged project ready in seconds, what was analysed is kept there (`Store` in `src/session/store.ts`):

- Only in that folder (`defaultFolder` in `src/session/store.ts`: `%LOCALAPPDATA%\ecmascope\cache` on Windows,
  `~/Library/Caches/ecmascope` on macOS, `$XDG_CACHE_HOME/ecmascope` or `~/.cache/ecmascope` elsewhere), or one you name
  with `--cache-dir`. A folder inside the project, or one the project lies in, keeps nothing of it (`keyOf` in
  `src/session/store.ts`).
- Outside Windows the folder is made with `0700` and each file with `0600`: readable by you only. It holds what the model
  holds and more: the text of comments and the absolute paths of the project on this machine. Treat it like the source
  code.
- What is stored is read as untrusted input: it is used only when its format, its checksums, the versions it was made with
  and its shape all hold, and any doubt deletes it, after which the project is analysed anew (`read` in
  `src/session/store.ts`). Its body is read with `v8.deserialize`, which makes data, never functions or classes.
- Several servers share it without a lock: each writes a draft of its own and renames it into place, and each checks what
  it reads. Nothing is ever deleted there but what carries a name the store gives its files; when it is tidied or
  cleared, only files that also begin with the store's own first bytes (`own` in `src/session/store.ts`).
- `--no-cache` neither reads nor keeps anything there; `ecmascope cache clear` deletes it (`src/cli/run.ts`).

**The server watches what it holds.** For a project it holds, it watches the folders of the project for changes (`Watcher`
in `src/session/watch.ts`), with Node.js's `fs.watch`: that tells the names of what changed, and reads and writes nothing.
`ecmascope mcp --no-watch` turns it off.

**Start it as an installed command.** Install it once (`npm install -g ecmascope`) and start `ecmascope mcp`. Do not
start it with `npx` in the folder of a project: there npm obeys the project's `.npmrc`, which can load code of the
project into every Node.js process (`node-options`) or fetch the package from another registry, before EcmaScope even
starts. See [docs/setup.md](docs/setup.md).

## What the model holds

The model holds names, paths and signatures of the project. Of its code it holds only default values of parameters
and the values of enums, which are part of signatures; values of constants are left out, as they can be secrets. Of
its comments it holds the first sentence of documentation comments, the text of `@ai` notes and `@deprecated`, and the
text of `TODO`, `FIXME` and `HACK` lines. Control characters in names and messages of the project are removed or
spelled out (`src/text.ts`). Treat a model like the source code it was made from.

## What counts as a vulnerability

For example: code of an analysed project being run; EcmaScope reading a file outside the root of the project, or
writing anything but the model and its own files in the cache folder; an existing file that is not a model being
replaced; a stored analysis being used though it is damaged or made for something else; the compiler process reaching
anything its permissions do not name.

EcmaScope has no telemetry, no account and no network access. What your agent sends to its own vendor is up to the
agent, not to EcmaScope.
