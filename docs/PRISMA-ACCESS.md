# Access Graph declarations and previews

AWS Studio includes the Access Graph compiler, policy interpreter and schema editing
tools. They describe row visibility, scoped roles, field readers and writers, named
permissions and commands in Prisma doc comments.

The demo-board Lambdas evaluate Access Graph through the request runtime from
`database.access.forRequest()`. The framework supplies the same interpreter to
Pothos through `aws-studio/graphql/access`. Register `accessGraphPlugin` in
the builder and pass the compiled `{ policy, rows, settings }` in `accessGraph`.
Create the GraphQL context after session verification with `createGraphQLAccessContext`,
passing the request runtime and a viewer lookup derived from that session. The plugin
loads the viewer once, before the first bound field resolves: a request whose lookup
fails never reaches a resolver, and a write's check inside the repository transaction
reads no session (a second connection there can exhaust a small pool). When a session
has no application user yet, the lookup returns `null`: every rule then matches no row
and every write is refused. Do not invent a placeholder key for that case. The
resolver that provisions the user calls `context.access.identify(viewer)`; the field's
result, its payload's fields and later writes are then judged as that user.
Pass the runtime as a factory, `() => database.access.forRequest()`, rather than one
snapshot: after each authorized write the plugin takes a fresh snapshot, so the
mutation's payload is judged against the facts its write changed (a membership it
created or removed). A single snapshot keeps the request's first reads throughout.

Bind an exposed model's Pothos object with `access: { model: "Task" }`.
The plugin filters hidden rows on bound outputs and checks every scalar against
the matching column. Use `access: { field: "columnName" }` for a field alias
and set conditionally readable fields nullable. A server-only column fails
schema build. Use `access: { permission: "permissionName" }` for a gated field.

Pass unpaginated candidate rows to list fields with `access.page`. The
plugin filters before the page is sliced. Use `visibleGraphQLRows` to count
the same visible rows. Mutations declare `access: { model, verb, command? }`
and call `withGraphQLAccessMutation` inside the repository transaction before
applying the authorized assignments. Pass the stored row, proposed client
assignments and the transaction-bound access runtime. Existing repository
ownership predicates still apply. When the same mutation writes further rows with
client input (a child created with its parent, another model its command names),
authorize each with `authorizeGraphQLAccessWrite(context, info, { model, verb,
command?, row, assigned, runtime })` in the same transaction before writing it. It
answers with the binding's own refusals and is accepted only while the bound
mutation is running. Rows the server derives with no client input (a creator's
owner membership, a counter) are effects of the authorized write, not grants.

Contract Chain checks the executed schema against the authored contract.
A GraphQL type exposing a governed model must have the plugin binding.
For a renamed GraphQL object backed by a model, declare its actual model
explicitly. Verify the same public read and write paths with executed tests.

## Authoring

Use `/// @access(…)` above a model, scalar field or enum. A scalar field or enum value
can carry a trailing directive on its own declaration line. Long directives can
continue across consecutive `///` lines. Keep explanatory prose separate.

```prisma
/// @access(read, create: isMe(ownerId))
model Note {
  id      Uuid   @id @default(uuid())
  ownerId Uuid
  owner   User   @relation(fields: [ownerId], references: [id])
  title   String
}
```

This example declares intended access; it does not add a public API or install an
enforcement hook. The compiler checks relation, identity and field references against
the authored schema.

| Declaration | Example | Meaning |
| --- | --- | --- |
| Model | `read, update(title): isMe(ownerId)` | The selected actions and columns for that identity. |
| Model | `roles: members[isMe(userId) && status == ACTIVE].role` | Resolve the actor's role through the selected membership. |
| Model | `from: parent` | Inherit a required parent's scope, actions, caps and denies. |
| Model | `only: [read]` | Cap inherited actions; never grant access. |
| Model | `deny read: status == DRAFT && !publish` | Remove rows from the readable set, including inheriting descendants. |
| Model | `fields(a, b), readonly` | Apply one field rule independently to each named scalar. |
| Field | `readonly` / `serverOnly` | Describe a field that cannot be client assigned / cannot enter a bound client API. |
| Field | `write: isMe(ownerId)` | Describe who may assign the field. |
| Field | `PENDING -> ACCEPTED: email == auth.email` | Check both stored and proposed state. |
| Enum | `publish: [EDITOR]` | The exact roles holding a named permission; `[]` preserves a permission held by nobody. |
| Enum value | `...READER, update, protected` | Inherit another role, add actions and protect the stored value from client replacement. |
| Model | `command publishNote, update(title): publish && status == DRAFT` | Name a command's audience, state and affected columns. |

Conditions combine with `&&`, `||`, `!` and parentheses. Each allow alternative names
one audience and may narrow it by row state or exclude an identity. `isMe(field)`
compares a principal key or principal foreign key with verified identity. Explicit
comparisons such as `email == auth.email` use the principal's corresponding unique
field. Relation rules such as `parent.read` follow that relation's own readers.
Unsupported or ambiguous expressions produce a diagnostic at their source span.

A root model with `roles:` can add a separate `read: isMe(ownerId)` directive
when the root has no deny rule. It compares an actual foreign key to the verified
principal. This gives the owner direct row access. Models using `from:` still
require the inherited membership and obey their own guards. Use named owner
commands for owner create, update or delete, and continue scoping the repository
statements by owner. Set the owner from the verified session.

A permission matrix can list action and permission holders above an enum, or place
grants on enum values. Do not declare the same action in both forms. Role spreads
inherit the lower role's grants. Scope limits and deny rules restrict grants;
field restrictions and protected values apply after a grant qualifies.

## Studio

Open **Database → Schema → Access**, or press Ctrl/Cmd+., to inspect a declaration.
The inspector links effective rules to their source and edits role/permission cells.
**Preview with sample data** evaluates rules over test rows using the shared interpreter.
**Review source changes** shows policy changes before saving. These previews establish
the result for the supplied rows; they do not query production or prove application
enforcement. Existing application authentication and domain validation remain separate.

## Adopting in an existing application

An application without directives stays on the legacy path: Contract Chain requires
nothing new and its owner-scoped repositories remain the boundary. The first
directive in contract.prisma opts the application in, and from then on the API
proof also requires these files, which the starter that uses Access Graph includes:

| File | What it must establish |
| --- | --- |
| `compute/http/graphql-api/schema/authorization.test.ts` | An inventory classifying every root field by what decides its access, failing on an unclassified field, and a sweep running each permission-gated field as every role of the role enum |
| `compute/http/graphql-api/schema/client-access.test.ts` | Every table-backed type's bound model and every mutation's write binding, against the generated field settings |
| `compute/http/graphql-api/type-fixtures/client-database.ts` | The repository methods resolvers may reach, with `@ts-expect-error` for each write that bypasses a policy boundary |
| `compute/http/graphql-api/type-fixtures/table-access.ts` | Every generated field setting names a column of the record its GraphQL type is built from |

Contract Chain treats every file directly under `schema/` other than `index.ts`,
`builder.ts` and `errors.ts` as a feature module that needs its own test, so keep
shared authorization helpers beside `graphql-context.ts`.

Migrate incrementally. Pin the existing behavior first with executed tests on real
rows, including refusals, and keep them unchanged through the migration. Then
declare the rules, bind each object and mutation, and narrow the GraphQL context's
database type so resolvers reach only reads and guarded write methods. A guarded
method opens the transaction, locks the rows the decision reads, loads the stored
row and hands the resolver that row, the transaction's runtime and the only
functions that write. Keep a frozen copy of any permission matrix the application
had before migrating in its tests: the generated role policy feeds both the client
and the API, so comparing them with each other proves nothing.

The runtime factory, `identify`, a `null` viewer and `authorizeGraphQLAccessWrite` are additions: an
application created against an earlier framework keeps its behavior until it adopts
them. If its context object already exposes `refresh()`, the plugin calls it after
each authorized write, which repeats what such an application did itself. To adopt,
replace a hand-written refreshing context with `createGraphQLAccessContext(() =>
database.access.forRequest(), loadViewer)`, replace a viewer the application
mutates in place after provisioning with `context.access.identify(viewer)`, return
`null` from the lookup where it returned a placeholder key, and
replace direct `runtime.authorize` calls for a mutation's further rows with
`authorizeGraphQLAccessWrite`. Keep the API's authorization tests unchanged
through each replacement.

## Generation and source owners

Run from the repository root:

```sh
npm --workspace @repo/database run generate
```

This emits the ordinary Prisma contract, then validates access declarations and emits:

| Artifact | Contents |
| --- | --- |
| `packages/database/src/generated/client-access.ts` | Field settings, row rules, access policy and field audiences. |
| `packages/database/src/generated/access-graph.json` | Compiled graph, semantic fingerprint and policy-module source digest. |
| `packages/api-contract/src/generated/access-policy.ts` | Browser-safe role/permission declarations. |

No directives is a valid input. Keys and database clock fields still receive derived
read-only metadata, while row rules and role exports remain empty. Generation does
not change the public GraphQL schema or client operations. Never edit these generated
artifacts by hand.

Optional `packages/database/prisma/access/index.ts` can default-export a policy object
with a differently named principal or compatibility command declarations.
Schema-local commands are declared beside the models they affect. Policy-module
files and their normalized source digest are included in the graph artifact; Contract
Chain checks generated policy against current source. The boilerplate needs no module.

The implementation owners are:

| Source | Responsibility |
| --- | --- |
| `packages/aws-studio/database/access-syntax.ts` | Token spans, parsing and syntax diagnostics. |
| `packages/aws-studio/database/access-rules.ts`, `access-graph.ts` | Validate and lower declarations into a policy graph. |
| `packages/aws-studio/database/client-access.ts` | Compile row/field settings, policies and generated exports. |
| `packages/aws-studio/database/access-graph-artifact.ts` | Semantic fingerprint and policy-module identity. |
| `packages/aws-studio/cli/database/emit-client-access.ts` | Generate artifacts. |
| `packages/aws-studio/database/access-runtime.ts` | Shared policy interpreter for application adapters and Studio previews. |

## Runtime integration boundary

`createAccessRuntime(policy, rows, settings, reader)` accepts a reader implementing
`find(model, where)`. It provides visibility, field read/write checks, role/permission
answers, write authorization, explanations and request-scoped snapshots. `can`,
`roles` and `permissions(...).can` answer for a group and for every row that inherits
its scope through `from:`. A snapshot memoizes each read for its whole life: take a
new one after a write when later decisions must see it. The reader
must supply authoritative rows and the caller must supply verified viewer identity.

An adopting application must bind policy decisions to its actual read and write
paths, preserve pagination/count semantics, authorize stored and proposed values in
the appropriate transaction, and account for every affected row and client assignment.
Authentication, domain validation, transaction execution and service effects stay in
application code. A preview or a client permission hint cannot authorize a write.

The generic compiler/interpreter regression suites use independent schemas and
in-memory rows. Run them from the repository root with
`node --import tsx --test packages/aws-studio/database/test/*.test.ts`. The app's database and
API tests cover the concrete repository behavior, including Project's owner-scoped access.
