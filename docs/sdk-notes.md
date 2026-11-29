# MCP SDK surface — `@modelcontextprotocol/server` v2

Recorded by P2.1 from the installed package: `package.json`, `README.md`,
`dist/*.d.mts` and a live in-process spike. This is the surface P2.2 must code
against; if the installed package ever disagrees, the package wins and this file
is re-recorded.

## Installed version

- `@modelcontextprotocol/server@2.4.0` (exact, pinned in `package.json`).
- It is the v2 stable line implementing the `2026-07-28` MCP spec; v1 was the
  single `@modelcontextprotocol/sdk` package.
- The package depends on `@modelcontextprotocol/core@2.4.0` and `zod@^4.2.0`.
  P2.1 also declares `zod@4.6.7` directly (see D16 below) so P2.2 can import it
  without relying on transitive hoisting.

## `createMcpHandler(factory, options?)`

Exact declaration (`dist/createMcpHandler-DzlXH0KL.d.mts`):

```ts
declare function createMcpHandler(
  factory: McpServerFactory,
  options?: CreateMcpHandlerOptions,
): McpHttpHandler;
```

`McpServerFactory`:

```ts
type McpServerFactory = (
  ctx: McpRequestContext,
) => McpServer | Server | Promise<McpServer | Server>;

interface McpRequestContext {
  era: 'legacy' | 'modern';
  authInfo?: AuthInfo;      // HTTP only; pass-through from handler.fetch options
  requestInfo?: Request;    // HTTP only
}
```

The factory is called **once per HTTP request** (modern path) and once per
connection/probe (stdio). It must return a **fresh** `McpServer` (high-level) or
low-level `Server`; returning a shared/already-connected instance is rejected
(`assertNotServing`). Zero-argument factories remain valid. Construct the
high-level server with:

```js
import { McpServer } from '@modelcontextprotocol/server';
const server = new McpServer({ name: 'rewind', version: '0.1.0' });
```

`McpServerOptions` = `ServerOptions & { maxToolInputElements?: number }`.
`ServerOptions` includes `supportedProtocolVersions?: string[]`,
`requestState`, and other protocol options; the default
`supportedProtocolVersions` is the legacy 2025 list (see below).

`CreateMcpHandlerOptions`:

```ts
{
  legacy?: 'stateless' | 'reject';          // default 'stateless'
  onerror?: (error: Error) => void;
  responseMode?: 'auto' | 'sse' | 'json';   // default 'auto'
  bus?: ServerEventBus;
  maxSubscriptions?: number;                // default 1024
  keepAliveMs?: number;                     // default 15000, 0 disables
  maxRequestBodySize?: number;              // default 4194304 (4 MiB)
}
```

The return value `McpHttpHandler` is:

```ts
{
  fetch: (request: Request, options?: { authInfo?: AuthInfo; parsedBody?: unknown }) => Promise<Response>;
  close: () => Promise<void>;
  notify: ServerNotifier;   // toolsChanged / promptsChanged / resourcesChanged / resourceUpdated
  bus: ServerEventBus;
}
```

## Tool registration and `config.inputSchema` (settles D16)

`McpServer.registerTool(name, config, handler)` — exact first overload:

```ts
registerTool<
  OutputArgs extends StandardSchemaWithJSON,
  InputArgs extends StandardSchemaWithJSON | undefined = undefined,
>(
  name: string,
  config: {
    title?: string;
    description?: string;
    inputSchema?: InputArgs;
    outputSchema?: OutputArgs;
    annotations?: ToolAnnotations;
    icons?: Icon[];
    scopeChallenge?: ScopeChallengeHandler;
    _meta?: Record<string, unknown>;
  },
  cb: ToolCallback<InputArgs>,
): RegisteredTool;
```

**`config.inputSchema` does NOT accept a plain JSON Schema object.** It requires
a `StandardSchemaWithJSON` — a Standard Schema v1 schema that also implements
`~standard.jsonSchema` (draft 2020-12 conversion). The type is:

```ts
interface StandardSchemaWithJSON<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaV1.Props<Input, Output> &
    StandardJSONSchemaV1.Props<Input, Output>;
}
```

The handler is `(args, ctx) => CallToolResult | InputRequiredResult | Promise<...>`,
where `args` is the schema's inferred output. Verified at runtime:

- passing the raw object `{ type: 'object', properties: {...} }` to
  `inputSchema` registers but the request fails: HTTP `500`,
  `{"error":{"code":-32603,"message":"Internal server error"}}`;
- `z.object({ a: z.string() })` works and `tools/list` emits a JSON Schema with
  `"$schema":"https://json-schema.org/draft/2020-12/schema"`;
- the SDK's own `fromJsonSchema(jsonSchema)` adapter works and passes the input
  JSON Schema through verbatim (no `$schema` injected).

There is also a deprecated raw-shape overload
`registerTool(name, { inputSchema?: ZodRawShape }, cb)` that auto-wraps a plain
`{ field: z.string() }` record with `z.object()` — Zod schemas only, not other
Standard Schema libraries and not JSON Schema.

**Decision:** `SCHEMA_BRIDGE=zod`. A Standard Schema is required, so P2.2 adds
`src/schema-bridge.js` (`toZod`) per D16. Zod v4 (`4.6.7`) implements both
`~standard.validate` and `~standard.jsonSchema`. The SDK-native
`fromJsonSchema()` remains a documented alternative if the zod bridge's emitted
schema diverges from the frozen `tools/list` output; it is not chosen because
D16 specifies the `toZod` bridge and zod is already the SDK's own dependency.

## `handler.fetch` and `handler.close`

- **fetch-shaped:** yes. `handler.fetch(Request, options?) → Promise<Response>`.
  `fetch` is an arrow-assigned bound property, so it can be detached.
  For plain `node:http` the SDK documents `toNodeHandler(handler)` from
  `@modelcontextprotocol/node` (not installed); P2.2's plan instead builds one
  `Request` from the buffered body and pipes the `Response` back by hand.
- **`handler.close()`:** sets the handler closed (later `fetch` throws
  `This MCP handler has been closed`), closes all `subscriptions/listen`
  streams, aborts in-flight modern exchanges and closes their per-request
  server instances, then resolves. Legacy serving is per-request and holds
  nothing, so it is unaffected.
- `handler.fetch` performs **no token verification**. `authInfo` passed in
  `options` is strictly pass-through to the factory and handlers; it is never
  derived from request headers. This is why P2.2 keeps auth in front of the
  handler.

## `tools/list` with no prior `initialize`

Yes. Verified in-process: a bare POST `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`
with `Content-Type: application/json` and
`Accept: application/json, text/event-stream` returns `200` and the tool list
with no preceding `initialize`. The legacy stateless fallback constructs a
per-request `WebStandardStreamableHTTPServerTransport` with
`sessionIdGenerator: undefined`, so there is no session to initialise.
The modern (2026-07-28) path is likewise per-request.

Note: a POST without `Accept` including **both** `application/json` and
`text/event-stream` is answered `406 Not Acceptable`. P2.2 must send that
`Accept` header.

## Protocol-version strings served

Two eras, chosen per request:

- **Modern:** `2026-07-28` only (`SUPPORTED_MODERN_PROTOCOL_VERSIONS`, an
  internal constant equal to `['2026-07-28']`). Modern requests carry a
  per-request `_meta` envelope claim:
  `_meta["io.modelcontextprotocol/protocolVersion"] = "2026-07-28"`, plus the
  standard `Mcp-Method` header (e.g. `tools/list`). A modern request missing
  `Mcp-Method` is answered `400` with code `-32020`.
- **Legacy (stateless fallback):** the exported
  `SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26',
  '2024-11-05', '2024-10-07']`. The exported `LATEST_PROTOCOL_VERSION` is
  `'2025-11-25'` and `DEFAULT_NEGOTIATED_PROTOCOL_VERSION` is `'2025-03-26'`.
  These are the core legacy constants, **not** the modern revision.

## JSON or SSE

- **Modern (2026-07-28):** `responseMode` controls it. `'auto'` (default)
  answers with a single JSON body unless the handler emits a related message
  before its result, in which case the exchange upgrades to SSE. `'json'` never
  streams (mid-call notifications are dropped); `'sse'` always streams.
  `subscriptions/listen` streams are always SSE regardless.
- **Legacy (2025-era stateless fallback):** always SSE
  (`Content-Type: text/event-stream`), observed on `tools/list` and
  `initialize`. The fallback takes only `maxRequestBodySize`; there is no
  JSON-response switch for the legacy leg.

## How the 2025-era fallback is chosen

`createMcpHandler` classifies each request itself (`classifyInboundRequest`).
A request is **legacy** when it carries no per-request `_meta` envelope claim:
claim-less POSTs (including `initialize` and 2025-era notifications), body-less
GET/DELETE session operations, all-legacy JSON-RPC batch arrays, posted
JSON-RPC responses, and empty/non-JSON POST bodies. With the default
`legacy: 'stateless'`, each such request is answered by a fresh instance from
the same factory over a stateless streamable-HTTP transport
(`sessionIdGenerator: undefined`); GET/DELETE are answered `405`. With
`legacy: 'reject'`, legacy requests are rejected with the
unsupported-protocol-version error (notifications get `202`). The exported
`isLegacyRequest(request, parsedBody?)` predicate runs the same classification,
for hand-wired routing. There is no handler-valued `legacy` option.

## Production dependency set — `npm ls --omit=dev --all`

```text
rewind@0.1.0 C:\Users\Intel\Desktop\projects\rewind\.opencode\worktrees\p21
+-- @modelcontextprotocol/server@2.4.0
| +-- @modelcontextprotocol/core@2.4.0
| | `-- zod@4.6.7 deduped
| `-- zod@4.6.7 deduped
+-- better-sqlite3@13.2.0
| `-- node-addon-api@8.9.2
`-- zod@4.6.7
```

## P2.2 implementation notes

- `src/schema-bridge.js` implements `toZod(jsonSchema)`: it builds a zod
  validator for the tool subset (string/integer/number/boolean/array/object,
  `properties`, `required`, `enum`, `description`, `default`, `minimum`,
  `additionalProperties:false`) but returns the original JSON Schema from
  `~standard.jsonSchema.input()`. `tools/list` therefore emits the exact
  `tools.js` schema (no `$schema`, no rewritten `required`), verified against
  all nine tools; zod is only the `~standard.validate` path.
- The SDK's default legacy stateless leg answers SSE and 406s a POST without
  `Accept: application/json, text/event-stream`. `src/mcp.js` adds that header
  before `handler.fetch` and unwraps the single `data:` frame back to
  `application/json` without re-serialising the JSON-RPC payload, so the frozen
  s11 test and `mcp-smoke` keep `JSON.parse`.
