# Handoff: build AWS Studio's agent tools and skills

You are working in `~/Desktop/code/knowledge-engines/aws-studio`. That is the AWS Studio
product repository: a local visual studio plus a framework for building AWS apps. Matt
ships it to other developers. Your job is to give Studio's in-product agent
(**Agent → Conversation**) read-only tools and skills, so it can answer real questions
about any user's project. Investigate first, then make a second-pass design for the best
implementation AWS Studio can have, then build it.

## Non-negotiable: this is product work

Everything you build ships to every AWS Studio user, on any project, with Claude or Codex.

- Define every tool and skill against what all projects have: the evaluated model,
  `framework-config/studio/descriptions.ts`, inputs, the local runtime, deployments, and
  the framework docs the release packs into each project (`scripts/pack.ts`).
- Use the pinned starter (`scripts/starters.json`, task-board) or neutral examples.
- Matt's own app, LawStruct (`../aws-studio-projects/lawstruct`), may be used only as a
  read-only manual smoke test. Never use it as a justification. Never put its name,
  domain or examples into Studio code, tests, prompts or docs.

## Read first

1. `AGENTS.md`: ownership contracts, release obligations, verification rules. Follow
   them. Also read ADR-010 (Studio and framework evolve independently) through the
   knowledge router at `docs/aws-studio-knowledge/README.md`.
2. `docs/proposals/agent-tools-and-skills.md`: the first-pass proposal. It defines tool
   groups, three skill layers, product requirements, build order and an evaluation plan.
   It's your starting point, not your spec.
3. How Conversation works today:
   - `client-app/server/agent-lab.ts`: the prompt, and the CLI invocation (one turn, no
     tools, isolated environment).
   - `client-app/shared/agent-context.ts`: the context contract.
   - `client-app/src/sightline/agent-context.ts` and `ConversationContext.tsx`: the
     context capture.
   - `client-app/server/project-summary.ts`: the README summary.
   - `docs/framework-studio/local-agent-lab.md` and `sightline.md`.
4. How Coding already gives a provider tools:
   - `client-app/server/agent-runtime/providers/claude.ts`: an in-process MCP tool over
     Claude's control channel.
   - `providers/codex.ts`: how unmanaged MCP servers are disabled.
   - `agent-runtime/policy.ts`.

## Repository state: handle carefully

`main` has uncommitted work belonging to two different changes. Neither is yours to
discard.

- **The Conversation overview change.** Your foundation; build on it. Its files:
  - `client-app/server/agent-lab.ts`, `client-app/server/snapshot.ts`,
    `client-app/server/project-summary.ts`
  - `client-app/shared/agent-context.ts`, `client-app/shared/model.ts`
  - `client-app/src/sightline/agent-context.ts`,
    `client-app/src/sightline/ConversationContext.tsx`
  - `client-app/test/agent-context.test.ts`, `client-app/test/execution-evidence.test.ts`,
    `client-app/test/project-summary.test.ts`
  - `docs/framework-studio/{development-logs,local-agent-lab,sightline}.md`
  - `docs/proposals/`
- **Matt's unrelated work.** Leave every one of these files exactly as it is:
  - `QUICKSTART.md`, `README.md`
  - `client-app/server/index.ts`, `client-app/server/starter-picker.ts`
  - `client-app/src/icons.ts`, `client-app/src/scene/{look,render}.ts`,
    `client-app/src/views/EntityIcon.tsx`
  - `client-app/test/issues.test.ts`, `client-app/test/starter-picker.test.ts`
  - `docs/aws-studio-knowledge/studio/rendering.md`,
    `docs/framework-studio/ui-design-system.md`
  - `client-app/public/icons/generic/x-white.svg`

Create a branch named `agent-tools`. First, commit the overview change's files only. Then
commit your own work there in logical commits. Never push, merge, tag, publish or bump a
version.

**Tests.** The test wrapper needs the starter checkout beside the repo:

```sh
git clone https://github.com/drmatt13/aws-studio-starter-projects.git ../aws-studio-starter-projects
```

Then check out the commit pinned in `scripts/starters.json`. Until that's in place, run
unit suites from `client-app` with:

```sh
node --conditions=development --import ./test/support/register-css.mjs --import tsx --test test/<file>.test.ts
```

## Phase 1: investigate (verify; don't trust memory)

Write `docs/proposals/agent-tools-research.md`, with sources and dates, covering:

- **Claude Code CLI and Codex CLI.** How each runs non-interactively with exactly one
  MCP server (Studio's) and no user or global MCP servers, plugins, hooks or skills. Tool
  allowlists, turn limits, timeouts, streaming tool-call events and structured final
  output. Studio's current isolation flags must survive.
- **AWS's agent offerings.** Agent Toolkit for AWS, which AWS says succeeds the awslabs
  MCP servers, and the managed **AWS MCP Server**, GA since May 2026. Establish their
  tools, authentication (SigV4 and any proxy), regions, read-only controls, pricing
  (reported as no extra charge beyond the AWS usage incurred), documentation search
  without authentication, and the licence of AWS's curated skills. Also check which
  awslabs servers still matter, such as pricing, CloudWatch and IAM.
- **The open Agent Skills standard** (agentskills.io, `SKILL.md`). The required
  front-matter fields and how each CLI discovers skills.

## Phase 2: second-pass design

Write `docs/proposals/agent-gateway-design.md`. Start from the position below, then
challenge each point with what Phase 1 found. Where you depart from it, say why. Include
a section headed "Changes from the first proposal".

### Starting position: I believe this is the best design

1. **Studio is the only MCP server the CLI sees.** A per-request **Studio agent
   gateway** hosts Studio's own tools in-process. It also proxies a small set of vetted
   upstream servers, starting with AWS's. That one choke point enforces:
   - the tool allowlist and read-only operations;
   - capability gating, so a tool appears only if the project uses the feature;
   - the existing sanitizer, provenance labels (`declared`, `synthesized`,
     `observed-local`, `observed-cloud`, `cached`) and size caps with cursors;
   - transcript recording.

   The CLI's own MCP configuration stays disabled, as Coding does today. Claude and
   Codex then get identical tools through MCP, so both providers ship in stage 1.
2. **Studio owns the project; AWS owns AWS.** Studio tools answer anything about the
   user's project: the declared model, routes, access, inputs, network, issues, cost,
   local runtime evidence, Studio's stored plans, activity and drift. Only Studio knows
   the declaration model, and AWS servers must never be asked to guess it. AWS's servers
   supply what Studio shouldn't rebuild:
   - AWS documentation and service guidance;
   - pricing;
   - live account reads, in particular CloudWatch logs and metrics, which Studio's
     capability matrix lists as not implemented;
   - live CloudFormation state.
3. **Cloud reads are opt-in per chat, and Studio enforces read-only.** They use the
   user's selected Studio AWS profile, with the account and region shown. The gateway
   allows only read operations. Document and recommend a read-only IAM role or session
   policy scoped to the app's stacks, because the gateway allowlist alone is not a
   security boundary. Documentation search needs no credentials but sends query text to
   AWS: offer it off by default, with that disclosure.
4. **Skills use the open `SKILL.md` format in all three layers, but Studio loads them.**
   A gateway `load_skill` tool does the loading, not the CLIs' native discovery. That
   keeps loading identical across providers, visible in the transcript, pinned to the
   right version, and isolated from the user's global skills.
   - **Studio skills** ship with the Studio host.
   - **Framework skills** ship in the `aws-studio` release package beside the guides
     `scripts/pack.ts` already packs, so each project gets skills for its pinned
     framework (ADR-010).
   - **Project skills** live in `framework-config/studio/skills/<name>/SKILL.md`.
   - **AWS's curated skills** may be bundled or offered only if their licence allows,
     each vetted and capability-gated.
5. **Open decisions, settled:**
   - Source excerpts: yes, as an opt-in group, off by default, behind a deny-list.
   - Cloud reads: yes, through the AWS MCP Server via the gateway, off by default.
   - Providers: both in stage 1.
   - Custom MCP: later, as another gateway upstream labelled "not covered by Studio's
     guarantees".
6. **The always-sent prompt shrinks to about 3,000 characters.** It keeps identity and
   safety rules, app name and README summary, mode and freshness, counts, workload IDs by
   role, the selection, and the skill index. The runtime-evidence rules move into the
   `debug-a-request` skill.
7. **Design the gateway so Coding can reuse its read-only tools later.** Don't wire that
   up now.

The design must also cover:

- the tool result contract;
- the agent panel UX: tool group toggles with rough token cost and a local-or-AWS label,
  skill lists, and tool calls and results under each answer;
- how retries replay recorded results;
- privacy;
- the adoption path for existing apps and older framework pins;
- release qualification impact;
- the evaluation plan.

Keep going without waiting for review. Matt asked for an implementation.

## Phase 3: build stage 1

1. **The gateway and multi-turn loop, for both Claude and Codex.** Hold a hard turn cap
   and timeout, and stream tool-call events to the UI.
2. **The slim always-sent prompt and `load_skill`.**
3. **Studio tools:** `overview`, `search`, `describe`, `connections`, `issues`.
4. **Studio skills:** `explain-the-project`, `debug-a-request`, `studio-navigation`.
5. **The agent panel:** toggles for tool groups and skills, saved per project, and the
   transcript showing each tool call and its result.
6. **Tests and guides.** Unit and contract tests on the starter fixture: privacy
   canaries, size caps, capability gating, provider argument isolation, retry replay.
   Update the affected guides in the same change.
7. **An evaluation harness.** About 30 questions on the starter fixture, a mix of lookup
   and no-lookup questions, scored on grounded correctness, input tokens and latency
   against today's packed prompt. Run a small sample through a signed-in CLI if one is
   available, and record the results.

## Phase 4: continue in this order while each stage stays green

1. The security and runtime tools: `access`, `routes`, `inputs`, `network`, then the
   Local runtime group.
2. The AWS documentation upstream.
3. Framework skills from the release docs.
4. The project-skills loader.
5. Cloud reads through the AWS MCP Server.

Build and test cloud reads against fakes only.

## Hard stops: ask Matt first

- Any live AWS call, deploy or credentialed request. AWS documentation search counts as
  a network call: ask once before the first real one.
- Any version bump, tag, publish or release-qualification run.
- Changing an existing ownership contract or relaxing a test assertion.
- Anything that would send project data to a service other than the provider CLI or an
  AWS service the user explicitly enabled.

## Finish with

`docs/proposals/agent-tools-REPORT.md`, listing:

- what was built and verified, with commands and results;
- what was deferred and why;
- evaluation results;
- the decisions that need Matt.

Then stop.
