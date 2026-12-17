import ts from "typescript";
import { clean, shortened } from "../text.ts";
import { isGeneratedText } from "./comments.ts";
import type { HttpCallFact } from "./facts.ts";
import type { Owner } from "./owners.ts";

/**
 * Finds the places that send an HTTP request, as the code writes them: the client by where its name comes from, never by
 * the name alone, and never by a type from an installed package; the verb and the address as far as the code fixes them.
 * Nothing of the project runs: a constant is read, never computed. docs/mapping.md, "Outgoing HTTP calls", says it in
 * public.
 */

const K = ts.SyntaxKind;
const F = ts.SymbolFlags;

/** How many constants deep an address is followed: `ORDERS` from `API` from `ROOT`. */
const LEVELS = 3;
/** The longest source text an entry holds. */
const LONGEST = 200;

/** A part of an address: fixed text, or the source text of an expression that is not fixed. */
type Piece = string | { expression: string };

/** What a call says about its verb. */
type Verb = { verb: string } | { verbExpression: string };

/**
 * A place found, before it knows the declaration around it. `at` is the node whose line counts; `address` and `verbFrom`
 * are the expressions that gave the address and a verb that is not fixed, for telling a wrapper.
 */
type Found = Omit<HttpCallFact, "from" | "holder" | "line"> & { at: ts.Node; address?: ts.Expression; verbFrom?: ts.Expression };

/**
 * A function of the project that sends one request for its callers: where among its parameters the address is, and its
 * verb, fixed or also a parameter.
 */
interface Wrapper {
  client: string;
  addressAt: number;
  verb: { verb: string } | { at: number };
}

/** The packages whose clients are known, by the name of what is imported: `default` and `*` for the whole module. */
const PACKAGES: Record<string, Record<string, string>> = {
  axios: { default: "axios", "*": "axios", axios: "axios" },
  ky: { default: "ky", "*": "ky" },
  ofetch: { ofetch: "ofetch", $fetch: "ofetch" },
};
const ANGULAR = "@angular/common/http";

/** Methods that name their verb. axios also has forms that send a form. */
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const FORMS: Record<string, string> = { postForm: "POST", putForm: "PUT", patchForm: "PATCH" };

/** What a library or one of its client objects sends to. */
interface Source {
  client: string;
  /** What interceptors are registered on: the declaration of a client object, or the library. */
  identity: ts.Node | string;
  /** The fixed base of a client object, as pieces of text; absent without a base. */
  base?: Piece[];
  /** A base that is not fixed. */
  open?: true;
}

/** What a program says about all its clients: where interceptors are registered. */
interface Scan {
  /** The identities with an interceptor for requests. */
  intercepted: Set<ts.Node | string>;
  /** The program names HTTP_INTERCEPTORS or withInterceptors(: any HttpClient may get a base there. */
  angular: boolean;
}
const scans = new WeakMap<ts.Program, Scan>();
/** The source a declaration stands for, worked out once per program; null for none. */
const sources = new WeakMap<ts.Program, Map<ts.Node, Source | null>>();
/** Whether the first comments of a file say that a tool wrote it. */
const generated = new WeakMap<ts.SourceFile, boolean>();
/**
 * The wrapper a function is, worked out once per program and stage; null for none. Each stage has its own answer, so that
 * it does not depend on which file is read first: at stage 1 only a request in the body counts.
 */
const wrappers = new WeakMap<ts.Program, [Map<ts.Node, Wrapper | null>, Map<ts.Node, Wrapper | null>]>();

export class HttpCalls {
  /** In the order of the file. */
  readonly found: HttpCallFact[] = [];
  private readonly checker: ts.TypeChecker;
  private readonly program: ts.Program;
  /** The line of a node in the file of the model. */
  private readonly line: (node: ts.Node) => number;
  /** An address builder or a generated address was followed: something can stand before it. */
  private opened = false;
  /** The expressions the last call recognized took its address and its verb from. */
  private lastAddress: ts.Expression | undefined;
  private lastVerb: ts.Expression | undefined;

  constructor(program: ts.Program, line: (node: ts.Node) => number) {
    this.program = program;
    this.checker = program.getTypeChecker();
    this.line = line;
  }

  /** Looks at a call or `new`; a place that sends a request is added to `found`. */
  at(node: ts.CallExpression | ts.NewExpression, owner: Owner): void {
    if (!ts.isCallExpression(node)) return;
    const found = this.recognize(node) ?? this.wrapped(node);
    if (!found) return;
    const { at, address: _address, verbFrom: _verb, ...call } = found;
    this.found.push({ ...call, from: owner.key, holder: owner.holder, line: this.line(at) });
  }

  /** A request with what the call itself says, with the expressions it took address and verb from. */
  private recognize(call: ts.CallExpression): Found | undefined {
    this.lastAddress = this.lastVerb = undefined;
    const found = this.recognizeCall(call);
    return found && { ...found, ...(this.lastAddress ? { address: this.lastAddress } : {}), ...(this.lastVerb ? { verbFrom: this.lastVerb } : {}) };
  }

  /**
   * A call of a wrapper: the client of the wrapper, the verb from it or from the argument, the address from the argument,
   * always open at its front. Not inside a wrapper: there the call only hands on, and the callers of that one count.
   */
  private wrapped(call: ts.CallExpression): Found | undefined {
    if (call.arguments.length === 0) return undefined;
    const wrapper = this.wrapperOf(call.expression);
    const argument = wrapper && call.arguments[wrapper.addressAt];
    if (!wrapper || !argument || ts.isSpreadElement(argument) || call.arguments.slice(0, wrapper.addressAt).some(ts.isSpreadElement)) return undefined;
    const around = ts.findAncestor(call.parent, isFunctionWithBody);
    if (around && this.wrapperOfFunction(around, 0)) return undefined;
    let verb: Verb;
    if ("verb" in wrapper.verb) verb = { verb: wrapper.verb.verb };
    else {
      const given = call.arguments[wrapper.verb.at];
      verb = given && !ts.isSpreadElement(given) ? this.verbOf(given) : { verbExpression: this.text(call) };
    }
    const address = this.address(argument);
    return { client: wrapper.client, ...verb, ...address, ...(address.path !== undefined ? { baseKnown: false as const } : {}), at: nameOf(bare(call.expression)) };
  }

  /** The wrapper a called function of the project is. */
  private wrapperOf(callee: ts.Expression): Wrapper | undefined {
    const fn = this.functionOf(callee);
    return fn && this.wrapperOfFunction(fn, 0);
  }

  /** The function of the project a callee stands for, with its body: a function, a method, or a function in a variable. */
  private functionOf(callee: ts.Expression): ts.SignatureDeclaration & { body: ts.Node } | undefined {
    callee = bare(callee);
    const name = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : undefined;
    let symbol = name && this.checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & F.Alias) symbol = this.checker.getAliasedSymbol(symbol);
    for (const d of symbol?.declarations ?? []) {
      if (!this.isOwn(d) || isAmbient(d)) continue;
      const fn = (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) && d.initializer ? bare(d.initializer) : d;
      if (isFunctionWithBody(fn)) return fn;
    }
    return undefined;
  }

  /**
   * Whether a function is a wrapper: in its body exactly one request whose address is a parameter of its own, unchanged or
   * handed to an address builder, with a fixed verb or a verb that is a parameter too. One stage more counts as the same:
   * a function whose body makes no call but one of a wrapper, handing on its own parameters.
   */
  private wrapperOfFunction(fn: ts.SignatureDeclaration & { body: ts.Node }, stage: number): Wrapper | undefined {
    let stages = wrappers.get(this.program);
    if (!stages) wrappers.set(this.program, stages = [new Map(), new Map()]);
    const known = stages[stage === 0 ? 0 : 1];
    if (known.has(fn)) return known.get(fn) ?? undefined;
    known.set(fn, null);
    const calls: ts.CallExpression[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) calls.push(n);
      ts.forEachChild(n, visit);
    };
    visit(fn.body);
    const opened = this.opened;
    const requests = calls.map(c => this.recognize(c)).filter(f => f !== undefined);
    this.opened = opened;
    let found: Wrapper | undefined;
    if (requests.length === 1) {
      const [request] = requests as [Found];
      const addressAt = this.parameterAt(fn, request.address, true);
      const verb = request.verb !== undefined ? { verb: request.verb } : this.parameterAt(fn, request.verbFrom, false);
      if (addressAt !== undefined && verb !== undefined) found = { client: request.client, addressAt, verb: typeof verb === "number" ? { at: verb } : verb };
    } else if (requests.length === 0 && calls.length === 1 && stage === 0) {
      // get(url) { return this.request("get", url); }: the outer one only hands on.
      const [call] = calls as [ts.CallExpression];
      const inner = this.functionOf(call.expression);
      const wrapper = inner && inner !== fn ? this.wrapperOfFunction(inner, 1) : undefined;
      const argument = (at: number) => {
        const a = call.arguments[at];
        return a && !ts.isSpreadElement(a) && !call.arguments.slice(0, at).some(ts.isSpreadElement) ? a : undefined;
      };
      const addressAt = wrapper && this.parameterAt(fn, argument(wrapper.addressAt), false);
      if (wrapper && addressAt !== undefined) {
        if ("verb" in wrapper.verb) found = { client: wrapper.client, addressAt, verb: wrapper.verb };
        else {
          const given = argument(wrapper.verb.at);
          const fixed = given && this.verbOf(given);
          const at = given && this.parameterAt(fn, given, false);
          if (fixed && "verb" in fixed) found = { client: wrapper.client, addressAt, verb: fixed };
          else if (at !== undefined) found = { client: wrapper.client, addressAt, verb: { at } };
        }
      }
    }
    known.set(fn, found ?? null);
    return found;
  }

  /**
   * Which parameter of the function an expression is, written as its name and never assigned to; with `builder`, also
   * handed to an address builder of the project, or a local constant set so.
   */
  private parameterAt(fn: ts.SignatureDeclaration & { body: ts.Node }, e: ts.Expression | undefined, builder: boolean): number | undefined {
    if (!e) return undefined;
    e = bare(e);
    if (builder && ts.isCallExpression(e) && e.arguments.length === 1 && this.isOwnFunction(e.expression)) e = bare(e.arguments[0]!);
    if (!ts.isIdentifier(e)) return undefined;
    const symbol = ts.isShorthandPropertyAssignment(e.parent) && e.parent.name === e ? this.checker.getShorthandAssignmentValueSymbol(e.parent) : this.checker.getSymbolAtLocation(e);
    const d = symbol?.valueDeclaration;
    if (!d) return undefined;
    if (builder && ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const && ts.findAncestor(d, isFunctionWithBody) === fn) {
      return this.parameterAt(fn, d.initializer, true);
    }
    const at = fn.parameters.findIndex(p => p === d);
    if (at < 0 || !ts.isIdentifier(fn.parameters[at]!.name) || fn.parameters[at]!.dotDotDotToken) return undefined;
    // url = url.trim(): the address is changed.
    let assigned = false;
    const visit = (n: ts.Node): void => {
      if (assigned) return;
      if (ts.isIdentifier(n) && this.checker.getSymbolAtLocation(n) === symbol) {
        const p = n.parent;
        if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind >= K.FirstAssignment && p.operatorToken.kind <= K.LastAssignment) assigned = true;
        if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p))) assigned = true;
      }
      ts.forEachChild(n, visit);
    };
    visit(fn.body);
    return assigned ? undefined : at;
  }

  private recognizeCall(call: ts.CallExpression): Found | undefined {
    const callee = bare(call.expression);
    const [first, second] = call.arguments;
    if (!first) return undefined;
    // fetch(input, init), window.fetch(…)
    if (this.isFetch(callee)) {
      let input = bare(first), request: ts.Expression | undefined;
      if (ts.isNewExpression(input) && this.isGlobal(input.expression, "Request") && input.arguments?.[0]) {
        request = input.arguments[1];
        input = input.arguments[0];
      }
      const verb = this.verbOfOptions(second) ?? this.verbOfOptions(request) ?? (this.mayBeRequest(input) ? { verbExpression: this.text(input) } : { verb: "GET" });
      return { client: "fetch", ...verb, ...this.address(input), at: nameOf(callee) };
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      // xhr.open(verb, address) on a value made with new XMLHttpRequest()
      if (method === "open" && second && this.isXhr(bare(callee.expression))) {
        return { client: "xhr", ...this.verbOf(first), ...this.address(second), at: callee.name };
      }
      const on = VERBS.has(method) || method in FORMS || method === "request" || method === "raw" ? this.source(callee.expression) : undefined;
      if (on) return this.method(on, method, call, callee.name);
      // A generated client in the form of hey-api: (options.client ?? client).get({ url: "/x/{id}", … })
      const object = VERBS.has(method) && isGenerated(call.getSourceFile()) ? this.objectOf(first) : undefined;
      const url = object && property(object, "url");
      if (url && isTextLike(url)) return { client: "generated", verb: method.toUpperCase(), ...this.address(url), at: callee.name };
    }
    // A library or client object called itself: axios(…), ky(…), ofetch(…), api(…), this.client(…)
    const self = ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee) ? this.source(callee) : undefined;
    if (self && self.client !== "httpClient") {
      const config = bare(first);
      // axios({ url, method })
      if (self.client === "axios" && !isTextLike(config) && !second) {
        const object = this.objectOf(config);
        const url = object && property(object, "url");
        if (!url) return { client: self.client, verbExpression: this.text(first), pathExpression: this.text(first), at: nameOf(callee) };
        return { client: self.client, ...this.verbOfOptions(object) ?? { verb: "GET" }, ...this.address(url, self), at: nameOf(callee) };
      }
      return { client: self.client, ...this.verbOfOptions(second) ?? { verb: "GET" }, ...this.address(first, self), at: nameOf(callee) };
    }
    return undefined;
  }

  /** A method of a client: `get(url)`, `post(url, body)`, `request(config)` or `request(method, url)`, `raw(url, options)`. */
  private method(source: Source, method: string, call: ts.CallExpression, at: ts.Node): Found | undefined {
    const [first, second] = call.arguments;
    const { client } = source;
    if (!first) return undefined;
    if (VERBS.has(method)) return { client, verb: method.toUpperCase(), ...this.address(first, source), at };
    if (method in FORMS) return client === "axios" ? { client, verb: FORMS[method]!, ...this.address(first, source), at } : undefined;
    if (method === "raw") return client === "ofetch" ? { client, ...this.verbOfOptions(second) ?? { verb: "GET" }, ...this.address(first, source), at } : undefined;
    // request
    if (client === "httpClient") {
      if (second) return { client, ...this.verbOf(first), ...this.address(second, source), at };
      // request(new HttpRequest(method, url, …)), also made apart
      let made = bare(first);
      if (ts.isIdentifier(made)) made = this.constant(made)?.value ?? made;
      if (ts.isNewExpression(made) && this.isAngular(made.expression, "HttpRequest") && made.arguments?.[1]) {
        return { client, ...this.verbOf(made.arguments[0]!), ...this.address(made.arguments[1], source), at };
      }
      return { client, verbExpression: this.text(first), pathExpression: this.text(first), at };
    }
    if (client !== "axios") return undefined;
    const object = this.objectOf(first);
    const url = object && property(object, "url");
    if (!url) return { client, verbExpression: this.text(first), pathExpression: this.text(first), at };
    return { client, ...this.verbOfOptions(object) ?? { verb: "GET" }, ...this.address(url, source), at };
  }

  /** An object literal, written there or in a constant. */
  private objectOf(e: ts.Expression): ts.ObjectLiteralExpression | undefined {
    let object = bare(e);
    if (ts.isIdentifier(object)) object = this.constant(object)?.value ?? object;
    return ts.isObjectLiteralExpression(object) ? object : undefined;
  }

  /**
   * The library or client object an expression stands for, by where it comes from: an import of a known package, a value
   * made with its `create` or `extend`, or a value whose written type is Angular's HttpClient or that `inject(HttpClient)`
   * gives. Nothing for anything else, also for a class of the project called HttpClient.
   */
  private source(e: ts.Expression, depth = 0): Source | undefined {
    e = bare(e);
    if (depth > 5) return undefined;
    const name = ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) ? e.name : undefined;
    const followed = name && this.follow(name);
    if (!followed) return undefined;
    if (!("kind" in followed)) {
      const client = PACKAGES[followed.module]?.[followed.name];
      return client ? { client, identity: client } : undefined;
    }
    let known = sources.get(this.program);
    if (!known) sources.set(this.program, known = new Map());
    if (known.has(followed)) return known.get(followed) ?? undefined;
    known.set(followed, null);
    const found = this.sourceOfDeclaration(followed, depth);
    known.set(followed, found ?? null);
    return found;
  }

  private sourceOfDeclaration(d: ts.Declaration, depth: number): Source | undefined {
    if (!this.isOwn(d)) return undefined;
    // http: HttpClient
    const type = (d as { type?: ts.TypeNode }).type;
    if (type && ts.isTypeReferenceNode(type) && this.isAngular(type.typeName, "HttpClient")) return { client: "httpClient", identity: "httpClient" };
    const value = ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) || ts.isParameter(d) ? this.initializer(d) : undefined;
    if (!value || !ts.isCallExpression(value) && !ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)) return undefined;
    // inject(HttpClient)
    if (ts.isCallExpression(value) && value.arguments.length === 1 && this.isAngular(value.arguments[0]!, "HttpClient")) return { client: "httpClient", identity: "httpClient" };
    // axios.create({ baseURL }), ky.create({ prefixUrl }), api.extend({ … }), ofetch.create({ baseURL })
    if (ts.isCallExpression(value)) {
      const made = bare(value.expression);
      if (!ts.isPropertyAccessExpression(made) || (made.name.text !== "create" && made.name.text !== "extend")) return undefined;
      const from = this.source(made.expression, depth + 1);
      if (!from || from.client === "httpClient") return undefined;
      const [options] = value.arguments;
      const object = options && this.objectOf(options);
      const base = object && (property(object, "baseURL") ?? property(object, "prefixUrl") ?? property(object, "prefix"));
      const inherited = { ...(from.base ? { base: from.base } : {}), ...(from.open ? { open: true as const } : {}) };
      if (options && !object) return { client: from.client, identity: d, open: true };
      if (!base) return { client: from.client, identity: d, ...inherited };
      const pieces = this.pieces(base, 0);
      return pieces.every(p => typeof p === "string") ? { client: from.client, identity: d, base: pieces } : { client: from.client, identity: d, open: true };
    }
    // const http = this.http
    return this.source(value, depth + 1);
  }

  /** A name that comes from Angular's package for HTTP under that name. */
  private isAngular(e: ts.Node, name: string): boolean {
    const followed = (ts.isIdentifier(e) || ts.isQualifiedName(e)) && this.follow(ts.isQualifiedName(e) ? e.right : e);
    return !!followed && !("kind" in followed) && followed.module === ANGULAR && followed.name === name;
  }

  /**
   * Where a name comes from: the import of a known package, as written, whether it is installed or not; else the
   * declaration of the project it stands for, behind imports and exports of the project.
   */
  private follow(name: ts.Node): { module: string; name: string } | ts.Declaration | undefined {
    let symbol = this.checker.getSymbolAtLocation(name);
    for (let i = 0; symbol && i < 20; i++) {
      const d = symbol.declarations?.[0];
      if (!d) return undefined;
      const imported = importOf(d);
      if (imported && (imported.module in PACKAGES || imported.module === ANGULAR)) return imported;
      if (!(symbol.flags & F.Alias)) return symbol.valueDeclaration ?? d;
      const next = this.checker.getImmediateAliasedSymbol(symbol);
      if (next === symbol) return undefined;
      symbol = next;
    }
    return undefined;
  }

  /** Where interceptors are registered in the program, and whether it names Angular's. Looked for once per program. */
  private scan(): Scan {
    let found = scans.get(this.program);
    if (found) return found;
    scans.set(this.program, found = { intercepted: new Set(), angular: false });
    for (const file of this.program.getSourceFiles()) {
      if (file.isDeclarationFile || !this.isOwn(file)) continue;
      if (file.text.includes("HTTP_INTERCEPTORS") || file.text.includes("withInterceptors(")) found.angular = true;
      if (!file.text.includes("interceptors")) continue;
      const visit = (n: ts.Node): void => {
        // x.interceptors.request.use(…)
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "use") {
          const request = n.expression.expression;
          if (ts.isPropertyAccessExpression(request) && request.name.text === "request" && ts.isPropertyAccessExpression(request.expression) && request.expression.name.text === "interceptors") {
            const source = this.source(request.expression.expression);
            if (source) found!.intercepted.add(source.identity);
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(file);
    }
    return found;
  }

  /** `fetch` of the platform: no declaration of the project, no parameter, no import. */
  private isFetch(callee: ts.Expression): boolean {
    if (ts.isIdentifier(callee)) return this.isGlobal(callee, "fetch");
    return ts.isPropertyAccessExpression(callee) && callee.name.text === "fetch" && ["window", "globalThis", "self"].some(name => this.isGlobal(callee.expression, name));
  }

  /** A name of the platform: written so, and declared nowhere in the project except in a description of what is there. */
  private isGlobal(e: ts.Expression, name: string): boolean {
    if (!ts.isIdentifier(e) || e.text !== name) return false;
    const symbol = this.checker.getSymbolAtLocation(e);
    return !(symbol?.declarations ?? []).some(d => this.isOwn(d) && !isAmbient(d));
  }

  /** Code of the project, not of the compiler's libraries or of an installed package. */
  private isOwn(declaration: ts.Node): boolean {
    const file = declaration.getSourceFile();
    return !this.program.isSourceFileDefaultLibrary(file) && !this.program.isSourceFileFromExternalLibrary(file) && !/[\\/]node_modules[\\/]/.test(file.fileName);
  }

  /** A value made with `new XMLHttpRequest()` where it is declared. */
  private isXhr(receiver: ts.Expression): boolean {
    const value = this.initializer(receiver);
    return value !== undefined && ts.isNewExpression(value) && this.isGlobal(value.expression, "XMLHttpRequest");
  }

  /**
   * What a variable or a property of `this` starts with where it is declared: its initializer, or for a property without
   * one, what the constructor of its class sets.
   */
  private initializer(e: ts.Expression | ts.Declaration): ts.Expression | undefined {
    const name = ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) && e.expression.kind === K.ThisKeyword ? e.name : undefined;
    const d = name ? this.declarationOf(name) : ts.isVariableDeclaration(e) || ts.isPropertyDeclaration(e) || ts.isParameter(e) ? e : undefined;
    if (!d || !this.isOwn(d)) return undefined;
    if ((ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) && d.initializer) return bare(d.initializer);
    if (!ts.isPropertyDeclaration(d) || !ts.isClassLike(d.parent) || !ts.isIdentifier(d.name)) return undefined;
    const property = d.name.text;
    const constructor = d.parent.members.find(ts.isConstructorDeclaration);
    let set: ts.Expression | undefined;
    for (const statement of constructor?.body?.statements ?? []) {
      if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
      const { left, operatorToken, right } = statement.expression;
      if (operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(left) && left.expression.kind === K.ThisKeyword && left.name.text === property) set = bare(right);
    }
    return set;
  }

  /** The declaration a name stands for, behind imports. */
  private declarationOf(name: ts.Node): ts.Declaration | undefined {
    let symbol = this.checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & F.Alias) symbol = this.checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  }

  /**
   * A constant of the project: what it is set to, with whether it stands at the top of a module. Parameters, fields,
   * variables and properties of objects are none: their value can differ from run to run or from build to build.
   */
  private constant(name: ts.Identifier): { value: ts.Expression; top: boolean } | undefined {
    const d = this.declarationOf(name);
    if (!d || !ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || !d.initializer || !this.isOwn(d)) return undefined;
    if (!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return undefined;
    const statement = d.parent.parent;
    return { value: bare(d.initializer), top: ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent) };
  }

  /** The verb an expression gives. */
  private verbOf(e: ts.Expression): Verb {
    this.lastVerb = e;
    const pieces = this.pieces(e, 0);
    const text = pieces.every(p => typeof p === "string") ? pieces.join("").trim() : "";
    return /^[A-Za-z]+$/.test(text) ? { verb: text.toUpperCase() } : { verbExpression: this.text(e) };
  }

  /** The verb in the options of a call (`{ method: "POST" }`); nothing when they do not say. */
  private verbOfOptions(options: ts.Expression | undefined): Verb | undefined {
    if (!options) return undefined;
    let object = bare(options);
    if (ts.isIdentifier(object)) {
      const found = this.constant(object);
      if (found && ts.isObjectLiteralExpression(found.value)) object = found.value;
    }
    if (!ts.isObjectLiteralExpression(object)) return { verbExpression: this.text(options) };
    const method = property(object, "method");
    if (method) return this.verbOf(method);
    // What is spread in can hold a method.
    return object.properties.some(ts.isSpreadAssignment) ? { verbExpression: this.text(options) } : undefined;
  }

  /** `fetch(request)` sends the method of the request, when it is one. */
  private mayBeRequest(input: ts.Expression): boolean {
    if (isTextLike(input)) return false;
    const type = this.checker.getTypeAtLocation(input);
    return (type.isUnion() ? type.types : [type]).some(t => (t.getSymbol() ?? t.aliasSymbol)?.name === "Request");
  }

  /**
   * The address: fixed parts joined, the rest as placeholders; the source text when nothing of it is fixed. A client object
   * with a fixed base puts it in front of an address that has no host of its own.
   */
  private address(e: ts.Expression, source?: Source): Pick<HttpCallFact, "path" | "pathExpression" | "baseKnown"> {
    this.opened = false;
    this.lastAddress = e;
    let pieces = this.pieces(e, 0);
    if (source?.base && hasText(pieces) && !isAbsolute(pieces)) pieces = joined(source.base, pieces);
    const written = render(pieces);
    if (!written) return { pathExpression: this.text(e) };
    const open = written.open || this.opened || source !== undefined && (source.open === true || this.isIntercepted(source));
    return { path: written.path, ...(open ? { baseKnown: false as const } : {}) };
  }

  /** An interceptor can put something before the address: on this client object, on its library, or on Angular's client. */
  private isIntercepted(source: Source): boolean {
    const { intercepted, angular } = this.scan();
    return source.client === "httpClient" ? angular : intercepted.has(source.identity) || intercepted.has(source.client);
  }

  /** The parts of a text: literals, templates, `+`, and constants inserted up to `LEVELS` deep. */
  private pieces(e: ts.Expression, depth: number): Piece[] {
    e = bare(e);
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isNumericLiteral(e)) return [e.text];
    if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.flatMap(s => [...this.pieces(s.expression, depth), s.literal.text])];
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === K.PlusToken) return [...this.pieces(e.left, depth), ...this.pieces(e.right, depth)];
    if (ts.isIdentifier(e) && depth < LEVELS) {
      const found = this.constant(e);
      // At the top of a module only a text counts; inside a function the constant names what the call sends.
      if (found && (!found.top || isTextLike(found.value))) {
        const inner = this.pieces(found.value, depth + 1);
        if (hasText(inner)) return inner;
      }
      const start = found ? undefined : this.generatedAddress(e);
      if (start) {
        const inner = this.pieces(start, depth + 1);
        if (hasText(inner)) return inner;
      }
    }
    // An address builder of the project: buildUrl(`/api/apps/${app}`) gives its argument, with a base before it.
    if (ts.isCallExpression(e) && e.arguments.length === 1 && isTextLike(e.arguments[0]!) && this.isOwnFunction(e.expression)) {
      const inner = this.pieces(e.arguments[0]!, depth);
      if (inner.some(p => typeof p === "string" && p.includes("/"))) {
        this.opened = true;
        return inner;
      }
    }
    return [{ expression: this.text(e) }];
  }

  /** A function or method the project declares. */
  private isOwnFunction(callee: ts.Expression): boolean {
    callee = bare(callee);
    const name = ts.isIdentifier(callee) ? callee : ts.isPropertyAccessExpression(callee) ? callee.name : undefined;
    const d = name && this.declarationOf(name);
    if (!d || !this.isOwn(d) || isAmbient(d)) return false;
    return ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) || (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d)) && !!d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer));
  }

  /**
   * The address of a generated client in the form of NSwag: a variable of a generated file, set once from texts, then only
   * `url_ = url_.replace("{id}", …)`, and `url_ += …` after a `?`. Its start is the address; what follows the `?` is a query.
   */
  private generatedAddress(name: ts.Identifier): ts.Expression | undefined {
    const d = this.declarationOf(name);
    if (!d || !ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || !d.initializer || !this.isOwn(d) || !isGenerated(d.getSourceFile())) return undefined;
    const start = bare(d.initializer);
    if (!isTextLike(start)) return undefined;
    const query = this.pieces(start, LEVELS).some(p => typeof p === "string" && p.includes("?"));
    const symbol = this.checker.getSymbolAtLocation(d.name);
    const around = ts.findAncestor(d.parent, n => ts.isFunctionLike(n) || ts.isSourceFile(n));
    let changed = false;
    const visit = (n: ts.Node): void => {
      if (changed) return;
      if (ts.isIdentifier(n) && n !== d.name && n.text === name.text && this.checker.getSymbolAtLocation(n) === symbol) {
        const p = n.parent;
        if (ts.isBinaryExpression(p) && p.left === n) {
          const kind = p.operatorToken.kind;
          const replaced = kind === K.EqualsToken && ts.isCallExpression(p.right) && ts.isPropertyAccessExpression(p.right.expression)
            && p.right.expression.name.text === "replace" && ts.isIdentifier(p.right.expression.expression) && p.right.expression.expression.text === name.text;
          if (!replaced && !(kind === K.PlusEqualsToken && query)) changed = true;
        } else if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) changed = true;
      }
      ts.forEachChild(n, visit);
    };
    if (around) visit(around);
    return changed ? undefined : start;
  }

  /** The source text of an expression on one line, at most `LONGEST` long; texts in it lose what an address loses. */
  private text(e: ts.Node): string {
    const file = e.getSourceFile();
    const start = e.getStart(file);
    const edits: [number, number, string][] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateLiteralToken(n)) {
        const from = n.getStart(file) + 1, to = n.end - (n.kind === K.TemplateHead || n.kind === K.TemplateMiddle ? 2 : 1);
        const raw = file.text.slice(from, to), safe = withoutSecrets(raw);
        if (safe !== raw) edits.push([from - start, to - start, safe]);
      }
      ts.forEachChild(n, visit);
    };
    visit(e);
    let text = file.text.slice(start, e.end);
    for (const [from, to, safe] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, from) + safe + text.slice(to);
    return shortened(clean(text), LONGEST);
  }
}

function isGenerated(file: ts.SourceFile): boolean {
  let known = generated.get(file);
  if (known === undefined) generated.set(file, known = isGeneratedText(file.text));
  return known;
}

/** What only wraps an expression for the compiler: `(x)`, `x!`, `x as T`, `x satisfies T`, `<T>x`. */
function bare(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
}

/** The node whose line counts for a call: the name that is called. */
function nameOf(callee: ts.Expression): ts.Node {
  return ts.isPropertyAccessExpression(callee) ? callee.name : callee;
}

function isTextLike(e: ts.Expression): boolean {
  e = bare(e);
  return ts.isStringLiteralLike(e) || ts.isTemplateExpression(e) || ts.isBinaryExpression(e) && e.operatorToken.kind === K.PlusToken && (isTextLike(e.left) || isTextLike(e.right));
}

function hasText(pieces: Piece[]): boolean {
  return pieces.some(p => typeof p === "string" && p.trim() !== "");
}

/** The value of a property of an object literal as written: the last one, `{ method }` as its name. */
function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  let found: ts.Expression | undefined;
  for (const p of object.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) found = p.initializer;
    else if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) found = p.name;
  }
  return found;
}

/** What a declaration imports, as written: `import axios from "axios"`, `import { ofetch }`, `export { x } from`, `require("axios")`. */
function importOf(d: ts.Declaration): { module: string; name: string } | undefined {
  const named = (n: ts.ImportSpecifier | ts.ExportSpecifier) => (n.propertyName ?? n.name).text;
  const moduleOf = (s: ts.Expression | undefined) => (s && ts.isStringLiteralLike(s) ? s.text : undefined);
  let module: string | undefined, name: string | undefined;
  if (ts.isImportClause(d)) [module, name] = [moduleOf(d.parent.moduleSpecifier), "default"];
  else if (ts.isNamespaceImport(d)) [module, name] = [moduleOf(d.parent.parent.moduleSpecifier), "*"];
  else if (ts.isImportSpecifier(d)) [module, name] = [moduleOf(d.parent.parent.parent.moduleSpecifier), named(d)];
  else if (ts.isExportSpecifier(d)) [module, name] = [moduleOf(d.parent.parent.moduleSpecifier), named(d)];
  else if (ts.isVariableDeclaration(d) && d.initializer) {
    const value = bare(d.initializer);
    if (ts.isCallExpression(value) && ts.isIdentifier(value.expression) && value.expression.text === "require" && value.arguments.length === 1) [module, name] = [moduleOf(value.arguments[0]), "default"];
  }
  return module === undefined || name === undefined ? undefined : { module, name };
}

/** An address with a scheme or a host of its own: a base does not go before it. */
function isAbsolute(pieces: Piece[]): boolean {
  const [first] = pieces;
  return typeof first === "string" && /^([a-z][a-z0-9+.-]*:)?\/\//i.test(first);
}

/** A base and an address, with one slash between them. */
function joined(base: Piece[], address: Piece[]): Piece[] {
  const end = base.length - 1, last = base[end];
  const start = typeof last === "string" ? [...base.slice(0, end), last.replace(/\/+$/, "")] : base;
  const [first] = address;
  const rest = typeof first === "string" ? [first.replace(/^\/+/, ""), ...address.slice(1)] : address;
  return [...start, "/", ...rest];
}

/** A function, method or arrow function with a body: what can be a wrapper. */
function isFunctionWithBody(n: ts.Node): n is ts.SignatureDeclaration & { body: ts.Node } {
  return (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)) && n.body !== undefined;
}

function isAmbient(d: ts.Declaration): boolean {
  return d.getSourceFile().isDeclarationFile || (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) !== 0;
}

/** Placeholders while an address is cleaned: characters no source text of ours holds. */
const OPEN = "", CLOSE = "";

/**
 * The pieces as one address without what the comparison does not need and the model must not hold: user and password
 * before the host, the query and the anchor. Nothing when no fixed text is left. `open`: it starts with a placeholder.
 */
function render(pieces: Piece[]): { path: string; open: boolean } | undefined {
  const expressions: string[] = [];
  let text = "";
  for (const p of pieces) {
    if (typeof p === "string") text += p.replaceAll(OPEN, "").replaceAll(CLOSE, "");
    else text += `${OPEN}${expressions.push(p.expression) - 1}${CLOSE}`;
  }
  text = withoutSecrets(text);
  const fixed = text.replace(new RegExp(`${OPEN}\\d+${CLOSE}`, "g"), "");
  if (fixed.trim() === "") return undefined;
  const path = clean(text.replace(new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g"), (_, i: string) => `\${${expressions[Number(i)]}}`));
  return { path, open: text.startsWith(OPEN) };
}

/** An address without user and password (`https://user:secret@host`), query (`?key=…`) and anchor (`#…`). */
function withoutSecrets(address: string): string {
  return address.replace(/^([a-z][a-z0-9+.-]*:)?\/\/[^/?#]*@/i, "$1//").replace(/[?#][\s\S]*$/, "");
}
