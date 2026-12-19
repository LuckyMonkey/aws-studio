# Proposal: read-only tools and skills for the AWS Studio agent

Status: proposal, 2026-12-16. Nothing here is implemented. This page names what AWS
Studio should ship to everyone who builds on it, and why. It leaves the how for later.

## Who this is for

Every AWS Studio user, on any project. That project could be the Task Board starter, an
app made with `--create-project`, or an app on an older framework release. Every tool and
skill below is defined against what Studio and the framework provide to all projects:
declarations, the evaluated model, descriptions, inputs, the local runtime, deployments.
Nothing depends on one application's domain. An application's own knowledge comes in only
through the project-skill extension point, which the application supplies.

## The problem

The Conversation agent runs one model turn with no tools, so everything it might need is
packed into the prompt before it knows the question. That fails in two directions, for
every project:

- **Too much for most questions.** Every question carries 4,569 fixed characters of
  instructions and Studio overview. That includes 1,471 characters of rules for reading
  runtime evidence, sent even for "what is this project?". With nothing selected, the
  workload list with descriptions grows with the project: 31 workloads came to 6,624
  characters.
- **Too little for many questions.** The prompt holds the selection and at most 3
  executions. So "what can write to this bucket?", "which routes are public?", "what will
  this deploy replace?" and "why did the deploy fail?" can't be answered unless the user
  happens to select exactly the right thing. Bigger projects make this worse.

Tools fix the second problem: the agent fetches what the question needs. Skills fix the
first: guidance for a kind of question loads only when that kind of question is asked.

## Product requirements

These apply to everything below, because Studio ships to people whose projects Studio's
maintainers will never see.

1. **Read-only.** No tool changes source, data, AWS or local runtime state. Writes stay in
   Studio's reviewed edit, deploy and Coding paths.
2. **Works on any project.** Tools are defined over the evaluated model and Studio's own
   stores, not over file layouts an app might not follow.
3. **Capability-aware.** A tool or skill is offered only when the project has the
   capability. With no managed database, `data_model` is absent; with no AgentCore
   declarations, the agent skill is absent. The agent never sees a tool that can only
   return "not used in this project".
4. **Version-correct.** Studio and the framework evolve independently (ADR-010). Framework
   skills therefore come from the framework release the project pins, so an app on an
   older release gets guidance that matches its own framework. Studio skills, about
   Studio's interface, ship with the Studio host.
5. **Private by default.** Results pass through the same Sightline projection and
   sanitizer as the Conversation capture today. Input and secret values, auth bodies, SQL
   results, Cognito user records, account IDs and local paths are never returned. A
   user's project data goes only to the provider CLI they signed in to.
6. **Provenance on every result.** `declared` comes from the evaluated source model,
   `synthesized` from CDK output, `observed-local` from the development collector,
   `observed-cloud` from an AWS read, and `cached` means a stored read with its
   `observedAt`. This keeps the existing rule that declared is not deployed, and that a
   missing record proves nothing.
7. **Bounded.** Each result is capped at about 4,000 characters, with a cursor, a
   `truncated` flag and an `omitted` list.
8. **Inspectable.** Each answer lists the skills it loaded and the tools it called, with
   results expandable. A retry uses the recorded results unless the user asks for fresh
   reads.
9. **Few tools with parameters.** Tool definitions are re-sent on every model turn, at
   roughly 100 to 200 tokens apiece, and weaker models choose better from short lists. So
   most tools take a `view` parameter, and tools come in groups the user switches on.
10. **Both providers.** Users have Claude or Codex, so every tool and skill must work
    through both CLIs Studio already supports.
11. **Works offline.** Everything except the Cloud reads group works without AWS
    credentials, without Docker and without a deployment.

## What stays in every prompt

About 3,000 characters, against 4,569 to 12,292 today:

- Identity and safety rules, without the runtime-evidence rules, which move to a skill.
- App name, the README's opening paragraph, mode (dev or prod) and source freshness.
- Counts and workload IDs grouped by role, without descriptions.
- The current selection with its description and up to 3 execution digests, as today.
- The skill index: one line per available skill saying when to use it.

## Tools

Each tool maps to a Studio surface that already exists for every project. The agent reads
what a user could read in Studio, in a form it can use.

### Group 1: Map (On)

The declared architecture from the evaluated model. Every other group builds on it.

| Tool | Studio source | Returns | Why every user needs it |
|---|---|---|---|
| `overview` | Snapshot | App identity, README summary, counts by kind, gateways, islands, mode, source and model status | The first move on a vague question, without sending a workload list every time. |
| `search(query, kinds?)` | Map search, resource navigator | Matching IDs with kind, title and one-line description | The entry point to anything not selected. The agent can't guess canonical IDs. |
| `describe(ids, view?)` | Inspectors, `descriptions.ts`, source index | Per entity: description, declared facts (runtime, memory, timeout, lanes, auth, placement, tags), source location and owner. `view: "infrastructure"` adds construct ID, logical IDs and CloudFormation types from the synth inventory. | The core lookup for workloads, routes, resources, stacks, inputs, agents and gateways. Every project's authored descriptions become usable on demand. |
| `connections(id, direction?, relation?)` | Map edges | Incoming and outgoing edges by relation: invokes, triggers, reads, writes, environment input, deploy condition, workflow step, failure destination | Answers impact and data-flow questions: what calls this, what feeds this queue, what breaks if I remove it. |
| `issues(scope?)` | Readiness issues, implementation checks, diagnostics | Readiness issues, missing handler source, model diagnostics, input setup problems, description and naming problems, source watch status | Answers "what needs attention?" The best triage entry point, and Studio already computes every item. |
| `cost(scope?)` | Cost estimates menu | Studio's estimate inputs and results for the project or a resource | Answers "what will this cost to run?" Every AWS user asks it, and Studio already estimates it. |

### Group 2: Security and configuration (On)

| Tool | Studio source | Returns | Why every user needs it |
|---|---|---|---|
| `access(id, direction)` | Permission readiness, identity policy, authorizers | `grants`: effective IAM actions and resources, database access and authorizer for a workload. `grantedBy`: everything that can act on a resource. | The most common security question, and the hardest to see on a map. |
| `routes(gateway?)` | HTTP and WebSocket gateway models | Routes with target, method, authorizer, and public or authenticated status | The API surface in one call: "which routes are public?" |
| `inputs(id?)` | Input declarations, deployment inputs, client environment | Inputs and secrets, their consumers, whether the dev and prod files supply them (present or missing, never values), and client-app environment mappings | Answers "why won't it start or deploy?" The client mappings explain how the frontend reaches the backend in any project. |
| `network(id?)` | VPC model | VPCs, subnets, placement, egress paths (NAT, IPv6 egress-only gateway, endpoints) | Egress and placement mistakes surface only in production. For example, a VPC workload calling an IPv4-only API with no NAT can be caught from declarations alone. |

### Group 3: Data and API contracts (On, when declared)

| Tool | Studio source | Returns | Why every user needs it |
|---|---|---|---|
| `data_model(view)` | Database workbench, migration history | `tables`: the Prisma contract's models, columns, relations and indexes, plus which workloads have database access. `migrations`: local status and pending changes. | Answers data questions without SQL access. Offered only when the project declares a database. |
| `graphql(view)` | GraphQL workspace, Contract Chain | `schema`: types and operations. `contract`: Contract Chain status and pending receipts. | Covers the framework's typed contract path. Offered only when the project uses it. |

### Group 4: Local runtime (On in Development)

Drills past the 3 digests and 4 records the capture carries today.

| Tool | Studio source | Returns | Why every user needs it |
|---|---|---|---|
| `runtime_status` | Docker status, local deploy status, collector | Docker engine, running containers and services, collector state and run ID | Answers "is anything running?" and explains missing logs instead of only saying collection is not configured. |
| `executions(resource?, outcome?, since?, cursor?)` | Development logs | Execution digests: outcome, HTTP status with provenance, duration, cold or warm, error | Debugging needs more than 3 executions. |
| `logs(resource?, level?, traceId?, text?, cursor?)` | Development logs | Sanitized records with correlation IDs | Answers what a handler actually printed. |
| `trace(traceId)` | Development traces | Span tree across resources, including incomplete and orphaned spans | Follows one request through gateway, authorizer, handler and downstream calls. |

### Group 5: Operations and deployments (On, stored data only)

Reads Studio's stored state and makes no AWS calls.

| Tool | Studio source | Returns | Why every user needs it |
|---|---|---|---|
| `activity(id?)` | Activity, operation logs | Recent operations (deploys, synths, migrations, workflow runs) with status, and a bounded log tail for one operation | Answers "why did my deploy fail?", the most common operations question. |
| `deployment(target, view)` | Deploy overview, saved plans, drift | `status`: target, stage, region, last deployed revision and stack status. `plan`: a saved plan's changes, with replacements of stateful resources flagged. `drift`: the last drift result. | Answers "is this deploy safe?" It reads saved plans and never creates one, because creating a plan runs project code. |

### Group 6: Cloud reads (Off; needs a selected AWS profile)

Live AWS calls cost latency, use the user's credentials and can touch real end users. They
stay opt-in, with the profile and target shown in the panel.

| Tool | Studio source | Returns | Why |
|---|---|---|---|
| `cloud_stack(target)` | Deploy status | Live CloudFormation status and recent events | Answers "what is the stack doing right now?" |
| `identity(view)` | Cognito workspace | Pools, clients, providers, groups and role mappings. No user records. | Compares sign-in configuration with what is deployed. |
| `domains` | Domains workspace | Domain intent with DNS, TLS and HTTP health observations | Answers "why isn't my domain serving?" |
| `frontend_release(view)` | Frontend release | Client-app release settings, history and results | Answers what frontend is published, and when. |

### Group 7: Source excerpts (Off)

| Tool | Returns | Why |
|---|---|---|
| `source(id \| path, range?)` | A bounded excerpt of a declaration or handler. A deny-list blocks env files, private inputs, `.cache`, CDK output and lockfiles. | Many "why does it do that?" answers live in code. It's off by default because Conversation is source-free today and Coding is the source-aware path. Enabling it is a product policy decision. |

### Deliberately excluded

- **Any write**, including creating plans, synthesizing and running workflows. These run
  project code or change state, so they stay reviewed Studio actions.
- **Input and secret values, SQL queries, Cognito user listings.** No user should have to
  trust that the agent handles these carefully, so it never receives them.
- **Arbitrary AWS API calls.** Only curated reads with fixed scope.

## Skills

A skill is a short guide for one kind of question. Its one-line description sits in the
skill index, and the agent loads the body with `load_skill(name)` when the question
matches. A skill says what to look up, in what order, how to read the results and what
never to conclude. Skills come in three layers, by who owns them and how they are
versioned.

### Studio skills: ship with the Studio host

About using and reading Studio itself. These are the same for every project on a given
Studio version.

| Skill | Use when | Why |
|---|---|---|
| `explain-the-project` | Asked what the app is or does | Purpose first, then parts grouped by purpose, counts last, kept short. |
| `debug-a-request` | A request fails, errors or behaves oddly | Holds the runtime-evidence rules now sent with every question: HTTP status provenance, unobserved is not failed, unread history. Sets the lookup order: route, authorizer, handler, executions, logs, trace. Moving these out is the biggest cut to the fixed prompt. |
| `read-a-plan` | Interpreting a deployment plan | Replacement versus update, logical ID moves, asset deltas, and what typed approval means. |
| `change-impact` | "What happens if I change or remove X?" | Consumers, stateful resources, pinned construct IDs, replacement risk. |
| `deploy-readiness` | Before a deploy, or after one fails | Issues, input supply, plan replacements, stateful resources, drift and egress, in that order. |
| `review-access` | Security or "who can reach X?" | Least-privilege checks: wildcard actions, public routes, missing authorizers, unscoped bucket prefixes. |
| `local-runtime` | Nothing running, no logs, Docker trouble | How to start the stack and enable collection. |
| `studio-navigation` | "How do I…" or "Where is…" in Studio | Conversation can't act, so pointing to the right view and action is how it helps. |
| `hand-off-to-coding` | The answer needs a source change | Drafts a scoped Coding task prompt instead of describing edits in chat. |

### Framework skills: ship in the project's pinned framework release

The release already packs 7 guides and 4 playbooks into every project's
`node_modules/aws-studio/docs`. Framework skills should be built from that same material,
so each project gets guidance for its own framework version.

| Skill | Use when | Source in the release |
|---|---|---|
| `declarations` | Declaring or changing workloads, resources, triggers or stacks | `FRAMEWORK.md` |
| `auth-flows` | Sign-in, sessions, tokens, federation, authorizers | `playbooks/auth.md` |
| `database-changes` | Schema, migrations, data access | `DATABASE.md`, `PRISMA-ACCESS.md`, `DATA-FEATURES.md` |
| `typed-contracts` | GraphQL schema, codegen, the client contract | `playbooks/typed-contract-propagation.md` |
| `feature-across-workloads` | A feature that spans several workloads | `playbooks/feature-build.md` |
| `dev-deployment` | Development deploys and local lanes | `DEV-DEPLOYMENT.md` |
| `prod-deployment` | Production deploys, approvals, teardown | `PROD-DEPLOYMENT.md`, `playbooks/prod-deployment.md` |
| `agentcore` | Agents, agent gateways and tools | `AGENTCORE.md` |
| `network-and-egress` | VPC placement, "can X reach Y?" | The `FRAMEWORK.md` network sections |
| `workflows-and-events` | Workflows, events, retries, replay | The `FRAMEWORK.md` workflow sections |
| `inputs-and-secrets` | Configuration, env files, missing values | The `FRAMEWORK.md` inputs sections |

Capability-aware: `agentcore` appears only when the project declares agents, and
`database-changes` only when it declares a database.

### Project skills: supplied by each application

The extension point for knowledge Studio can't have: the app's domain, conventions and
runbooks. A project declares them in a small manifest that points at docs it already has,
for example under `framework-config/studio/`. They appear in the panel labelled as
project-supplied. Studio defines only the format, validation and size limits. Projects
need not move or copy anything.

## Agent panel

- **Tools:** the seven groups as toggles with the defaults above, saved per project. Each
  group shows its rough token cost and whether it reads only local data or calls AWS.
- **Skills:** the three layers as lists with checkboxes, all on by default. Each index
  line costs about 30 tokens, so switching one off is about focus or trust, not cost.
- **Custom MCP (later):** a user or project can add an MCP server. Its tools appear as
  their own group, off by default, and labelled as not covered by Studio's read-only and
  privacy guarantees.

## Order to build

1. **Loop and core:** the tool loop for both providers (Coding already serves Claude an
   in-process tool over its control channel), the slimmer always-sent core, and
   `load_skill`. Tools: `overview`, `search`, `describe`, `connections`, `issues`. Skills:
   `explain-the-project`, `debug-a-request`, `studio-navigation`.
2. **Security and runtime:** `access`, `routes`, `inputs`, `network`, and the Local
   runtime group, with their Studio skills.
3. **Data and operations:** `data_model`, `graphql`, `activity`, `deployment`, `cost`.
   Framework skills from the release docs. Project skills manifest.
4. **Opt-in groups:** Cloud reads, Source excerpts, then custom MCP.

Each stage goes through the normal release path: adoption notes for existing apps,
starter fixture coverage and release qualification.

## How to know it's better

Build a fixed set of about 30 questions on the pinned starter fixture, so the check runs
with Studio's own tests on every release and never depends on a private app. Include
questions that need a lookup and questions that don't. Run each on a small and a large
model through both providers. Compare against today's packed prompt on three measures:
correct and grounded, input tokens, and latency. A stage ships only if no-lookup questions
get no worse and lookup questions go from unanswerable to answered.

## Open decisions

1. Should Source excerpts exist in Conversation at all, or stay Coding-only?
2. Should Cloud reads be allowed in Conversation, or only stored operations data?
3. What is the project-skill manifest's format and location?
4. Should both providers ship in stage 1, or should Claude go first?
