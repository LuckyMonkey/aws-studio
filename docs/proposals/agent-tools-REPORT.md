# Conversation tools and skills report

2026-12-16 to 2026-12-17 · Local branch `agent-tools` · [Research and sources](agent-tools-research.md) · [Design and departures](agent-gateway-design.md) · [Using the panel](../framework-studio/local-agent-lab.md#tools-and-skills)

## Delivered

The first commit, `5833d31`, records only the 15 requested overview files. Later commits add the Conversation gateway to the Studio host and remove the private project identifier from the supplied handoff while keeping its smoke-test restriction. No Coding task, app migration, resource identity change or version change is involved. I compared all 13 unrelated paths against their original checksums. The remaining working tree changes belong to the original checkout.

- **Host and providers.** One request-scoped Studio MCP inventory runs over Claude’s SDK channel or an authenticated Codex loopback endpoint. Studio validates selections, arguments and revision, projects fields before redaction, limits a page to 4,000 JSON characters, streams calls and results and validates the final answer. Eight calls and 45 seconds bound generation. A matching retry can reuse recorded observations from the last 32 requests in this project service. A miss requires a fresh request. Nothing in replay authorizes a new AWS call.
- **Panel.** Agent → Conversation → Tools shows local or AWS scope, approximate schema cost and skill ownership. Routine choices persist per project in browser storage. Context opt-out removes tools. New chat clears sensitive grants. Expand individual calls to inspect arguments, evidence, provenance, omissions and replay state. Recent dialogue can include earlier answers. Raw tool transcripts stay out of subsequent history.
- **Local inventory.** Map provides `overview`, `search`, `describe`, `connections` and `issues`. Security and configuration provides `access`, `routes`, `inputs` and `network`. Development adds `runtime_status`, `executions`, `logs` and `trace` from existing observations. Availability follows the selected model and reader. Optional `source` accepts a workload ID and returns line numbers and redacted declaration syntax after path, identity and hash checks. It omits values, handler bodies, comments and adjacent declarations.
- **Guidance.** `load_skill` serves five host guides, up to eleven capability-filtered guides from the app’s installed framework and up to twelve optional guides from `framework-config/studio/skills/<name>/SKILL.md`. Project guides start disabled. Studio reads bounded text only. Earlier framework releases without guides keep the host tools and Studio guides. The framework packer adds guidance to a future release. Existing archives and starter pins stay intact.
- **AWS.** Each AWS option starts disabled. `aws_docs` sends fixed service and topic terms to the unsigned documentation endpoint. `cloud_stack`, `cloud_logs` and `cloud_metrics` use the selected profile and a matching recent Deploy observation. The host signs fixed AWS MCP requests, verifies ownership and exposes status, event metadata, eligible log timestamps and severity hints, and Lambda metric sums. No provider-written code, arbitrary API, raw cloud messages or generic IAM explorer. Use a scoped read-only role. See the [permissions, supported Regions and limits](../framework-studio/local-agent-lab.md#tools-and-skills).

## Project introductions follow-up

The Studio host now offers **Application** by default, including `project_brief` and a capability-gated `data_model`. The brief combines authored descriptions with representative actions, explicit handoffs, logical data relationships and available GraphQL root operations. It distinguishes client selections from other saved schema fields. Optional **Project documents** enables `project_docs` for this chat and selection only. An older framework pin needs no change. [The design comparison](agent-gateway-design.md#explaining-unfamiliar-projects) explains how the evidence sources complement each other.

For a recognized introduction, the prompt asks both providers to explain a problem and walk through a concrete outcome. It replaces inventory and runtime context with a few relevant details from the validated capture. Both CLIs must still pass their checks before they can retrieve additional evidence. A narrow English matcher optimizes obvious questions. Other phrasings and languages retain the same tools. A model can still skip a requested lookup. Direct questions about implementation retain the technical context.

### What changed on the pinned starter

From `client-app`, run the offline introduction check with the same starter override as the main evaluation.

```sh
node ../scripts/with-test-project.mjs node --conditions=development --import ./test/support/register-css.mjs --import tsx test/conversation/introductions.ts
```

For “Tell me about Task Board”, the check follows the requested lookups locally. It checks four specific details beyond the generic README opening and inventory. The baseline lacked all four. The application brief linked tasks to projects, identified project archiving in client selections and found a task update in the saved schema outside those selections. The documents lookup added the README's active project role requirement.

| Variant | Opening characters | Result characters | Local reads in one run | Details supported |
| --- | ---: | ---: | ---: | ---: |
| Frozen packed prompt | 11,338 | 0 | 0 ms | 0/4 |
| Application | 2,565 | 1,349 | 20 ms | 3/4 |
| Application and Project documents | 2,492 | 3,274 | 6 ms | 4/4 |

The runs shared a workspace cache in that order. The prompt can be slightly shorter with documents enabled because the optional suggestion to enable them disappears. These figures exclude provider overhead, schemas and generation. They measure access to those four pieces of evidence. The original prompt could support other facts. An example of the intended answer style, written for this report, follows.

> Task Board helps people organize work by project. A project member can look up the tasks their role lets them see. Two people on the same project may see different lists. The sample API applies that same visibility check to the task count, so the total reflects what each person can actually browse. The client includes project creation and archiving. The saved API also describes task edits, though the inspected client operations don’t establish an editing screen.

### Follow-up verification

- **Unit and gateway contracts.** The focused command below passed 104/104 with no skips, including the new introduction, schema, API, document, replay, consent and bounded-assert checks. One new prompt test initially caught references to runtime evidence in product guidance. The next caught the ranker filling a spare slot with a generic handler. Both implementations were corrected and the checks stayed in place. The model-free tests cover both provider paths.
- **Integration.** `npm --workspace framework-studio run test:external-project` passed against a separate disposable checkout. The wrapped `--test --test-name-pattern="pinned host starts" test/agent-runtime-release.test.ts` passed the standalone host and tamper check.
- **Browser.** `npm run test:browser -- agent-tools.spec.ts --project=chromium-light --project=chromium-dark` from `client-app` passed 24/24. Playwright and Chrome DevTools covered the keyboard, temporary grant, persistence, streaming and transcript on fixtures at 390 and 1,440 pixels. DevTools reported no failed requests, console warnings, errors or horizontal overflow in the flow.
- **Static and startup.** `npm run test:quick` passed 24/24. `npm run lockfile:check`, `npm run build`, `npm run typecheck`, `node docs/aws-studio-knowledge/check.mjs` and its 11-fixture `--self-test` passed. Vite still warns about large chunks. The separate server TypeScript check passed after the introduction benchmark was added.
- **Evaluation.** Rerunning `test/conversation/evaluate.ts` offline gave 11,359 versus 3,347 mean opening characters across 30 questions. The gateway still supported 14 facts directly and 16 through lookups. No further paid generation was run. The earlier paid sample below predates the introduction changes. The quality of actual generated introductions still needs a blind review.
- **Database, synthesis and deployment.** Static schema reads and offline fixtures only for this follow-up. No database application, new synthesis, live AWS request, release qualification or publication. The full earlier verification and browser exceptions below remain on record. The two-hour aggregate gate was not repeated for this host-only change. The earlier local archive digest does not cover this follow-up.

From `client-app` the focused command is

```sh
node ../scripts/with-test-project.mjs node --conditions=development --import ./test/support/register-css.mjs --import tsx --test --test-concurrency=2 test/conversation*.test.ts test/agent-{context,tool-panel,lab}.test.ts test/project-summary.test.ts test/execution-evidence.test.ts test/deploy-observe.test.ts test/bounded-assert.test.ts
```

## Task Board evaluation

The sibling starter checkout is detached at `dac4776d63fb7d5498b3967d03f0cef0c934ee0e` from `scripts/starters.json`. All model and file tests use public, disposable fixtures. The harness freezes the prior packed prompt at the overview commit. Both variants use the same provider transport. The baseline has no tools. The fixture supplies local model reads and packaged guides, with no active log collector or cloud target.

From `client-app`, run the following offline. Appending a provider, sample size and optional model requests paid generation. Only the two-pair Codex sample was authorized and run.

```sh
node ../scripts/with-test-project.mjs node --conditions=development --import ./test/support/register-css.mjs --import tsx test/conversation/evaluate.ts
```

**Initial offline result.** The 30-question mean fell from 11,359 to 3,217 prompt characters, a 72% reduction before provider overhead, tool schemas and results. A deterministic evidence check supported 18 reference answers in the packed capture, including four handler mappings. The slim prompt supported 14 directly and all 16 remaining facts were retrievable through scoped calls. This measures availability of evidence. It does not predict how often a model finds or interprets it correctly.

**Signed-in sample.** The same command with `codex 2` used the default model during stage 1, before the later groups and prompt refinements. Measurements include process startup. Input tokens come from the CLI. Each row is one run.

| Question | Variant | Prompt characters | Input tokens | Wall time | Outcome |
| --- | --- | ---: | ---: | ---: | --- |
| Workload count | Packed | 11,380 | 10,959 | 4,778 ms | Correct, 31 |
| Workload count | Gateway | 3,190 | 9,399 | 4,773 ms | Correct, 31, no lookup |
| Sign-in Lambda memory | Packed | 11,365 | 10,958 | 6,463 ms | Declined for lack of evidence |
| Sign-in Lambda memory | Gateway | 3,175 | 38,502 | 12,650 ms | Correct, 128 MiB through `describe`, with source location |

Grounded answers rose from one of two to two of two. The direct answer used 1,560 fewer input tokens. The lookup used 27,544 more and took 6.19 seconds longer. A shorter prompt alone gives no general saving guarantee. The scorer matches expected facts and evidence on the requested entity. Human review is still needed for qualifications, misleading extra claims and false positives. These two pairs cannot establish a regression threshold or provider parity.

## Verification

Use `AWS_STUDIO_STARTERS="$PWD/../aws-studio-starter-projects"` from the repository root. Workspace checks used Node 24.22.2 and npm 11.19.1.

- **Startup and static checks.** `npm run test:quick` passed 24/24. `npm run typecheck` passed on the completed implementation. `node_modules/.bin/tsc --noEmit -p client-app/tsconfig.server.json` also passed after the final scorer change. `node docs/aws-studio-knowledge/check.mjs` passed with 40 pages, 929 links and 492 source references. Its `--self-test` passed 11 fixtures.
- **Focused tests.** From `client-app`, use the evaluation command prefix through `--import tsx` followed by `--test --test-concurrency=2 test/conversation*.test.ts test/agent-{tool-panel,context,lab}.test.ts test/project-summary.test.ts test/execution-evidence.test.ts test/deploy-observe.test.ts`. The 76 checks before the scorer additions passed. All three additional `test/conversation-evaluation.test.ts` checks passed. Coverage includes caps and cursors, concurrent calls, privacy canaries, unsupported features, deployment identity and expiry, untrusted skills, older pins, provider arguments, cancellation, HTTP streaming and replay. AWS transport and credentials were fakes. All three fixed cloud scripts also ran offline with a stubbed Python AWS caller.
- **Provider probes.** Installed Claude Code 2.1.332 and Codex 0.166.0 both completed an `overview` exchange and structured answer against local simulated model endpoints. Fake CLI tests cover private environment and argument handling, extra tools, inherited configuration, excess calls, oversize output and aborts. The signed-in comparison used Codex only.
- **Browser.** From `client-app`, `npm run test:browser -- agent-tools.spec.ts --project=chromium-light --project=chromium-dark` passed 20/20. Earlier combined coverage adding `agent-panel.spec.ts agent-awareness.spec.ts sightline.spec.ts` passed 96/98. The same two WebSocket checks failed on an isolated copy of `5833d31` with `sightline.spec.ts:339` in both themes. That fixture expects a token-bearing default URL to appear configured and valid. The existing WebSocket guard discards it. No assertion or guard was relaxed.
- **Interaction checks.** Playwright covered desktop and mobile, loading and errors, retry, keyboard focus and restoration, and inspecting a streamed result. A separate Chrome DevTools session found no app console errors, failed requests or horizontal overflow in the tested flow. Its local trace recorded INP 26 ms and CLS 0. The sessions were closed. Screenshots, logs and trace summary are under the ignored `output/playwright/agent-tools/`.
- **Offline packaging.** With the host runtime Node 26.13.0 and npm 11.20.0, `npm run pack:studio -- "$out" ../aws-studio-starter-projects/task-board/vendor/aws-studio-1.0.0.tgz` used an empty temporary destination. `tar -tzf` confirmed both adapters, the stdin helper, gateway modules and all five host skills. This is an inventory check of a working-tree archive that includes the pre-existing local changes. It is unqualified and unpublished.

| Artifact | SHA-256 |
| --- | --- |
| Studio 1.0.1 local distribution | `bbcc8df0a45a90e9d0ecba4a3a9ae078940134193212799e28dff5872e2a1b8f` |
| Starter framework 1.0.0 archive | `8fe456d841069048439bff46b36178848a365d06c640573feb7c31b665fd4af6` |

### Comprehensive offline gate

**`npm run verify` exited 1.** I started it while the cloud adapter was being written. Lockfile validation and the build passed. TypeScript reported a missing `cloudTools` export before the module was complete. The separate full typecheck passed with the finished code. I kept the original failures visible and checked each affected test independently.

| Area | Result |
| --- | --- |
| Framework and database unit tests | 818 passed, 2 skipped |
| CDK suite | 374 passed, 1 skipped |
| Local API, invocation and WebSocket suites | 26, 61 and 4 passed respectively, 2 invocation skips |
| Studio unit suite including creation and editing | 3,083 passed, 43 skipped, 2 failed |
| Integration | Both passed. `npm --workspace framework-studio run test:contract-propagation` passed the real offline Prisma → API → Codegen → client workflow and proof renewal within its disposable fixture. `npm --workspace framework-studio run test:external-project` passed independent project opening and reads. |
| Offline synthesis | The creation test passed both Development and Production synthesis with generated declarations and stack registration in a disposable app. No live synthesis or identity change was requested. |
| Database and Docker | Offline checks only. No live database, database application, Docker campaign or live DNS checks. |
| Deployed checks | None. No live account calls, infrastructure changes or credentialed AWS requests. |

All 48 skips in those suites match `.github/scripts/reviewed-skips.json` by exact test name. There were 35 Windows-only, five live database and eight separately enabled cases.

For the two Studio failures I used the same wrapped Node test command as the focused checks, selecting individual cases.

- `--test-name-pattern="pinned host starts" test/agent-runtime-release.test.ts` passed independently. The original failure came from the source-digest guard in `pinAgentRuntime` while Studio files were changing. No guard changed.
- `--test-name-pattern="container and agent removal include" test/editing-lifecycle.test.ts` examines an unrelated offline candidate installation failure. The comprehensive run reported a nonzero `npm ci --offline` during removal planning, with no npm error code. The case took 3,200 seconds in the full run and passed independently on a fresh fixture in 1,768 seconds. The installation failure did not reproduce. Its cause remains unconfirmed.

The completed implementation passed the separate full typecheck and both failing tests individually. There was no second comprehensive run. The two browser failures described above still reproduce. No test assertion changed to turn a failed check green.

## Limitations and decisions for Matt

1. Decide whether the lookup quality gain warrants a larger paid sample with both providers and small and large models. Set allowable token and latency regressions before drawing a shipment conclusion.
2. Confirm supported CLI versions and managed-machine policy. Claude enforces eight native turns and a $0.10 budget. Codex exposes one top-level exec turn and no documented internal model-request cap. Both share the call and time limits. Native tools and skill discovery are disabled, but administrator policy can still run outside Studio’s control. Claude reports the active inventory only after the first prompt. The Codex probe observed global instruction text even with user config ignored. Unexpected non-user servers, hooks and oversized config output can block startup. Use trusted installations.
3. Review the IAM role, account and cost envelope before any live AWS trial. Public documentation research was authorized. Product transports were exercised against fakes only. Managed AWS MCP response formats, signing and end-to-end account behavior remain unverified in production. Live pricing, broader metrics, log bodies and unrestricted search need separate privacy and cost decisions.
4. The introduction follow-up covers logical data relationships and a narrow GraphQL projection. Deeper API inspection, stored activity, plan, drift and cost tools still need their own projections and tests. Custom MCP, redistribution of AWS skills, full source access and Coding integration remain future work. The dispatcher is reusable without granting Coding any new authority.
5. Release decisions remain separate for Studio and the framework. Before publication authorize exact-archive qualification, including retained and upgraded apps, native platforms, installed-host flows and UI comparisons. No version bump, release qualification, tag, push, merge or publication was performed.
