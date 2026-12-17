import { isMemberKey, isTypeKey } from "../compiler/keys.ts";
import type { FileRelations, Place } from "../compiler/facts.ts";
import { MAX_HTTP_CALLS } from "../limits.ts";
import { ordinal } from "../text.ts";
import type { HttpCallsAnalysis, ModelHttpCall } from "./model.ts";

/** What the model knows of the files, for the calls in them. */
export interface HttpFiles {
  /** The ID of a place the compiler named, when the model has it (Builder.idOf). */
  idOf: (place: Place) => string | undefined;
  /** A tool wrote the file. */
  isGenerated: (path: string) => boolean;
  /** The file is test code: its calls are counted, not listed. */
  isTest: (path: string) => boolean;
  /** How many files the compiler gave no relations, and so no calls. */
  withoutRelations: number;
}

/**
 * The places that send an HTTP request, from what the compiler process found in each file: in the order of file and line,
 * at most MAX_HTTP_CALLS of them; `total` and `byClient` count all. `member` and `type` are IDs of nodes the model has,
 * absent where it has none; the entry stays.
 */
export function httpCallsOf(files: FileRelations[], { idOf, isGenerated, isTest, withoutRelations }: HttpFiles): HttpCallsAnalysis {
  const all: ModelHttpCall[] = [];
  let inTests = 0;
  for (const f of [...files].sort((a, b) => ordinal(a.path, b.path))) {
    if (isTest(f.path)) {
      inTests += f.httpCalls?.length ?? 0;
      continue;
    }
    const generated = isGenerated(f.path);
    for (const c of [...f.httpCalls ?? []].sort((a, b) => a.line - b.line)) {
      const member = isMemberKey(c.from) ? idOf({ path: f.path, key: c.from }) : undefined;
      const type = idOf({ path: f.path, key: isTypeKey(c.from) ? c.from : c.holder });
      // A generated client gets its base from where it is made.
      const open = c.baseKnown === false || generated && c.path !== undefined && !/^([a-z][a-z0-9+.-]*:)?\/\//i.test(c.path);
      all.push({
        // What a generated client sends with is not said.
        client: generated ? "generated" : c.client,
        ...(c.verb === undefined ? { verbExpression: c.verbExpression! } : { verb: c.verb }),
        ...(c.path === undefined ? { pathExpression: c.pathExpression! } : { path: c.path }),
        ...(open ? { baseKnown: false as const } : {}),
        ...(c.operationId ? { operationId: c.operationId } : {}),
        ...(member ? { member } : {}), ...(type ? { type } : {}),
        file: f.path, line: c.line,
      });
    }
  }
  const byClient: Record<string, number> = {};
  for (const c of [...all].sort((a, b) => ordinal(a.client, b.client))) byClient[c.client] = (byClient[c.client] ?? 0) + 1;
  return { version: 1, total: all.length, cap: MAX_HTTP_CALLS, byClient, meaning: MEANING, items: all.slice(0, MAX_HTTP_CALLS), limits: limitsOf(inTests, withoutRelations) };
}

const MEANING = "One entry per place in the code that sends an HTTP request, at the line where verb and address are named: what the code says, without the service that answers.";

/** What the entries leave out, in the same words for every model; only the two numbers change. */
function limitsOf(inTests: number, withoutRelations: number): string[] {
  const calls = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`, files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  return [
    "Recognized are fetch, XMLHttpRequest, Angular's HttpClient, axios, ky and ofetch, by their written import, and the client objects made from them; other libraries, such as node-fetch, got or superagent, and requests sent through code outside the project are not. WebSockets, EventSource, sendBeacon, GraphQL, gRPC and tRPC clients and data hooks such as useQuery or useSWR are no entries; what they send is one only where the project writes it with one of the clients above.",
    "baseKnown false means the address is open at its front: a base comes before it that is set elsewhere, in configuration, in a client object, by an interceptor or at run time, and is not known here.",
    "A base address set in configuration or at run time is not followed. What the address takes from run time, such as a parameter, a variable or what a call returns, stays an expression or a placeholder ${...}.",
    "An interceptor for requests counts for the whole program it is registered in: on a client object, every call of that object has baseKnown false; on axios itself, every call of axios; with Angular's interceptors, every call of HttpClient.",
    "Query and anchor are left out; a query that a helper function of the project adds stays a placeholder at the end of the path.",
    "A function of the project that sends one request for its callers, with the address as a parameter of its own, unchanged or handed to an address builder, is a wrapper: each call of it is an entry with the client of the wrapper, the address it is given and baseKnown false. The request in its body stays an entry with the address as an expression, and its callers stand for it. A function that does nothing but hand its parameters on to a wrapper counts as the same wrapper; further stages are not followed, and neither are wrappers that take verb and address in an object, such as request({ method, url }).",
    `Test code is left out: ${calls(inTests)} in test files ${inTests === 1 ? "is" : "are"} counted here and not listed.`,
    `${files(withoutRelations)} had no relations from the compiler, being too much for it or too slow; calls in ${withoutRelations === 1 ? "it are" : "them are"} missing.`,
  ];
}
