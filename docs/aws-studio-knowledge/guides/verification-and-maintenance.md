---
id: guides.maintenance
summary: Targeted verification, documentation schema/checks, and contract-driven maintenance.
read_when:
  - Choosing checks or updating architectural knowledge after implementation changes
source:
  - AGENTS.md
  - package.json
  - client-app/package.json
  - scripts/run-tests.mjs
  - scripts/test-tiers.mjs
  - scripts/pack-studio.ts
  - scripts/verify-studio-distribution.mjs
  - scripts/qualify-supported-starters.mjs
  - scripts/supported-starters.json
  - .github/workflows/verify.yml
  - docs/aws-studio-knowledge/check.mjs
related:
  - reference.invariants
  - reference.capabilities
  - guides.retrieval
---
# Verification and knowledge maintenance

Reproduce a failure with the smallest relevant test before using CI.
Use `npm run test:quick` for the picker, first install, project runtime, release
and toolchain checks. The warm target is 30 seconds. A first run also prepares
the test starter. Run `npm test` before you push. It runs every Studio and framework
test file except the measured slow files in `scripts/test-tiers.mjs`, using all but
one CPU core, in about two and a half minutes on an 11-core Mac. `npm run test:slow`
runs the slow files and both end-to-end suites. Each slow entry names its cause.
Fix that cause and delete the entry. Do not add a file to dodge a failure.

Run `npm --workspace framework-studio run test:contract-propagation` to exercise
the portable Prisma-to-client workflow. On a host with the native agent sandbox,
set `AWS_STUDIO_TEST_NATIVE_PROPAGATION=1` for the same command to also exercise
the guided request and automatic saved-source checks after acceptance. Both
workflows use a fixture provider and review only a disposable project. They
verify that the applied changes still require saved-source proof and that
the independent CLI gate passes after validation and review.

Use `npm run verify` for the full local build and suites. The platform
uses the starter commit in `scripts/starters.json`. Before a clean install,
set `AWS_STUDIO_STARTERS` to the local starter Git repository and run
`node scripts/bootstrap-test-peer.mjs` with the pinned Node and npm 11
toolchain. Tests that edit app source, state or dependencies use an isolated
copy of the prepared starter. [Working rules](../../../AGENTS.md)

In an installed app, run its application verification for generated contracts,
database output, schema and pending review state. Synthesis, browser checks,
Docker and live AWS/database integration have their own verification commands.


| Change | Focused checks / additional evidence |
| --- | --- |
| Studio fields/transactions/creation | `node --conditions=development --import tsx --test client-app/test/plan.test.ts client-app/test/transaction.test.ts client-app/test/draft.test.ts client-app/test/creation.test.ts`; add relevant refusal/rollback fixtures |
| Graph/rendering | Studio model/layout/landscape/labels/hover tests; actual browser resize/zoom/picking and representative timing measurements |
| Workflow/agent | Framework workflow/agent contract, compiler/interpreter tests; runner engine/agent E2E; live service behavior requires separate authorized evidence |
| Infrastructure/resource/identity | Relevant platform `packages/aws-studio/test/cdk/` and app-owned CDK tests. From the selected app, synth **both explicit dev/prod modes** using [Framework's procedure](../../FRAMEWORK.md#generated-contracts-and-verification), compare logical IDs for identity-sensitive moves. `npm run infrastructure:identity -- capture --mode dev\|prod [--bundling] --out <file>` synthesizes offline from cached context without credentials and `compare` reports identity (stacks, logical IDs, types, exports, dependencies, tags), property and asset changes separately; captures always write to `.cache/infrastructure-assembly-<mode>` because bundle sourcemaps make asset hashes depend on the output location |
| Deployment/secret review | Fake AWS/CDK plan/apply/guard/secret-review suites; reject stale/mismatched input before writes. No real deployment just to test a source edit |
| Application data/auth | Follow [data automation](../../playbooks/typed-contract-propagation.md) / [auth checklist](../../playbooks/auth.md). Build client before typecheck for changed routes. Migration planning is offline; application requires separate authorization |
| This wiki | `node docs/aws-studio-knowledge/check.mjs`; checker regression fixtures: `node docs/aws-studio-knowledge/check.mjs --self-test` |

For a documentation-only discovery pass, explicit task instructions may call for targeted
link/source/diagram checks and browser inspection instead of expensive application suites.
Record that scope rather than claiming `verify` passed. Code changes still follow the
repository gates above.

For a single test command run from the repository root, preserve workspace conditions (`--conditions=development --import tsx`). When failures appear in a changing checkout, report the actual failure and working-tree context; don't restore unrelated source to make verification pass.

## Verify first launch

Run `npm run studio` in a terminal without a selected project. The [picker](../../../client-app/server/starter-picker.ts) reads the current public catalog and materializes the selected directory from that same commit. The distribution fallback and noninteractive creation use the packaged starter. For source fallback, provide the pinned local catalog. Test both with a new sibling folder.

Open a clean clone with `--project`. The [project installer](../../../client-app/server/project-install.ts) checks the lock, archive, protocol and runtime before launching npm. Verify that reopening skips installation, an interrupted upgrade takes precedence and a partial dependency tree is preserved. A project selected implicitly cannot trigger first install.

## Qualify Studio and framework releases

### Support policy and publication

Studio 1.1.0 targets protocol 1 and bundles the same framework 1.1.0 archive as Task Board.
The packer and startup tests check the review exports in the pinned archive because
the development fixture installs a fresh build from source. Keep older apps on
their own framework until a developer reviews an upgrade.
No project pin advance or structural migration is required. Retain the original
[Studio distribution](https://github.com/drmatt13/aws-studio/releases/tag/v1.0.0)
with SHA-256 `3f8b70b00cfea7515c1604edc3a33b7262ba6fbf7ab16b42b5c78bd30c107162`
and the [historical starter](https://github.com/drmatt13/aws-studio-starter-projects/tree/a6d3220e285e9c0b9e5f541c4d513505239e8370/task-board).
The [supported list](../../../scripts/supported-starters.json) records app commits
and exact framework bytes. Keep each listed application until an announced
retirement identifies the last working Studio and a tested adoption path.
Support covers tested combinations. A new protocol, unrecognized layout or
arbitrary source rewrite needs explicit qualification.

1. Start from a short-lived branch. Compare against immutable tags, classify
   host, framework, template and infrastructure impact, and document downstream
   adoption. Include regression cases for customized apps, drift, interrupted
   writes and skipped versions where a transition applies.
2. Qualify the starter catalog on pull requests. Require **Qualify starter catalog**
   on its protected main branch. After the exact starter commit is available in
   that repository, update `scripts/starters.json` and keep the older commits
   reachable in the checkout. Template CI accepts only an empty review record
   with six successful executable checks and the exact first-review diagnostics.
   The full application gate still requires the owner's explicit decisions.
3. Use the [verification workflow](../../../.github/workflows/verify.yml).
   It packages once using the retained vendor archive. Each OS checks the same
   SHA-256, installs the candidate offline, opens a new app and verifies a
   customized retained checkout. The [historical test](../../../scripts/qualify-supported-starters.mjs)
   compares protected source and dependency bytes, including existing receipts
   and uncommitted work. Keep the current and historical starter checkouts
   available through `AWS_STUDIO_STARTERS` with full Git history.
4. Require [Studio smoke](../../../.github/workflows/quick.yml) on PRs to
   main. One Linux job checks metadata, documentation, startup, build and
   types. Target one to two minutes excluding queue time. Build and type
   checks overlap startup tests. A warm npm cache avoids a second starter
   install, while the tests still install the physical app offline. Commits,
   pushes and merges never trigger release qualification. For a native regression,
   dispatch `verify.yml` on the branch with `publish=false` and
   `scope=windows` for the restricted installer,
   `scope=windows-runtime` for CLI supervision, log persistence, the pinned
   agent host's named pipe, upgrade polling, the PowerShell helper, private
   directories, source and credential-file permissions and Docker job
   supervision under that same user, including child environment
   preservation, or `scope=drawer` for both Chromium themes and viewport
   sizes. These focused scopes cannot qualify a release.
5. With publication authority, dispatch once on main with `scope=release`
   and `publish=true`. **Release qualification** requires source, catalog,
   PostgreSQL, packaging and all four native hosts. Each runs build, framework,
   unit, physical creation and editing, contract propagation and independent
   project tests. Windows checks startup permissions and Apple Silicon runs
   the browser suite. Check expected platform and opt-in exclusions against
   the native and dedicated results. A canceled or partial run cannot publish.
   The publish job checks the current main commit, unused version and SHA-256
   of the same archive. A release dispatch with `publish=false` is a dry run
   and cannot be promoted later. Restrict
   direct branch, tag and release writes with repository rules and permissions.
   Workflow checks alone cannot constrain administrators publishing by hand.

On macOS, the release job runs five memory-intensive or timing-sensitive
Studio test files serially before the remaining unit files. Run
`npm --workspace framework-studio run test:unit -- --studio-group=macos`
to reproduce this step on a Mac. The unit group on other hosts includes
these files. The ordinary local `test:unit` command still runs every file.
The exporter fixture uses the CDK project configuration for source analysis
and excludes unrelated ambient test types from its TypeScript program.

The development framework sets `PSModulePath` inside the Windows PowerShell
supervisor, process identity and file permission probes before loading cmdlets.
The startup token probe runs in a fresh process and loads directly in Node
before dependency installation. Repeated permission checks share one PowerShell
process per thread. Each check reads the current ACL again. The worker runs
only built-in modules, independent of the calling thread's loader hooks.
The supervised app keeps its own environment.
The Studio 1.1.0 installer includes these changes. Existing apps on framework
1.0.0 can keep their pin and may still encounter slow shell startup on Windows
hosts with large module catalogs. To update app-side behavior, review the
framework upgrade separately.

The [CI test reporter](../../../.github/scripts/required-tests.mjs) rejects
pending tests, unexpected skips and empty suites. Review [named exclusions](../../../.github/scripts/reviewed-skips.json)
when changing a conditional test. Windows and POSIX tests must execute on the
applicable host. The Linux database job must execute every listed live
database case. A case-sensitive volume may skip the case-alias scenario.
Report separate opt-ins (native sandbox and preview, disposable SQL, DNS and
logging fixtures) as unverified unless exercised in their supported environment.
They do not count as passing coverage.

### Local rehearsal

After bootstrap, clean installation, build and `npm run verify`, run
`node .github/scripts/release-smoke.mjs acquire` under the project toolchain.
Use the same populated npm cache for the host. With the Studio toolchain on PATH,
set `AWS_STUDIO_CI_PROJECT_NODE` to the absolute project Node executable,
`npm_config_cache` to the cache and `AWS_STUDIO_CANDIDATE` to a new absolute
directory. Run `node .github/scripts/release-smoke.mjs pack`. Record its SHA-256
independently as `AWS_STUDIO_CANDIDATE_SHA256` and run
`node .github/scripts/release-smoke.mjs verify`. Keep the JSON evidence.

### Production identity

Studio's framework upgrade review verifies the candidate installation, source
preflight, and the Contract Chain. It reports production stateful impact as
unverified. Compare the exact production target in disposable, independently
installed copies of the before and after revisions. Use the same version of the
identity tool in both copies, the target's selected deployment inputs and cached
lookup context, and the same assembly location relative to each app root.

```sh
npm run infrastructure:identity -- capture --deployment <name> --out <before-or-after.json>
npm run infrastructure:identity -- compare <before.json> <after.json> --stateful
```

Repeat with `--bundling` on both captures to compare built assets. For an older
framework that predates named capture, invoke the current tool's
`cli/infrastructure-identity.ts` with the project Node and `--import tsx` from
the older app root. The synth still runs that app's own CDK entry point and
installed release. The count-only stateful report checks target and bundling
agreement for named captures and groups identity, property, and asset changes.
Keep raw captures and assemblies private. CloudFormation replacement and
deployed state still require the separately reviewed deployment change set.

For Task Board on Studio 1.0.1, the offline comparison with the 1.0.0 template
preserved identities and properties in dev (4 stacks, 37 resources) and prod
(13 stacks, 266 resources). Unbundled hashes include the project source tree.
Bundled dev matched exactly. In bundled prod, the migration and invocation task
build contexts differed only in the app instructions, quick start, database
smoke script and review record. The example agent's source map embeds its
checkout path. Its JavaScript matched. Compare staged bytes when interpreting
these differences. Never ignore an asset delta based on its resource type.

### Package a host release

Publish the exact framework archive selected by the starter lock and verify both the interactive server and snapshot mode.
The Studio identity lives in the root `package.json` and its lockfile.
The packer reads that version and records it in the installed package. Set the
bundled framework version and host runtime in `scripts/studio-release.json`.
When changing a managed Node pin, update `scripts/studio-node-archives.json` using
the digests published with that Node.js release. First-launch provisioning checks
the pinned archive digest before extracting and activating the runtime.
The framework package declares its own version,
runtime ranges, minimum Studio release, evaluator protocol and creator capabilities.
Retain the exact framework archive when releasing a Studio-only change.
`npm run pack:studio -- <destination> <retained-framework-archive>` packages that
artifact in the new Studio distribution. [Independent release decision](../architecture/decisions.md#adr-010--evolve-studio-and-projects-independently)

| Historical packer and fixture pins | Studio toolchain | Reference application toolchain |
| --- | --- | --- |
| Studio 1.0.0 with Framework 1.0.0 | Node 26.13.0 and npm 11.20.0 | Node 24.22.2 and npm 11.19.1 |
| Studio 1.1.0 candidate with Framework 1.1.0 or retained 1.0.0 apps | Node 26.13.0 and npm 11.20.0 | Node 24.22.2 and npm 11.19.1 |

Use the archive integrity to distinguish the public 1.0.0 build from earlier internal fixtures. Qualify an actual artifact on each intended
native host and runtime pair before advertising support. A source workspace
verification and a packaged native-host smoke establish different results.

Use a populated, writable npm cache for the intended host and two independent
Node installations with npm beside each executable. Pass a new evidence
directory whose parent exists.

```sh
npm_config_cache=/path/to/npm-cache /path/to/node26/bin/node scripts/verify-studio-distribution.mjs \
  /path/to/aws-studio-1.1.0-distribution.tar.gz /path/to/node26/bin/node \
  /path/to/node24/bin/node /path/to/new-smoke-directory
```

On Windows set `$env:npm_config_cache`, use the corresponding `node.exe` paths
and run in an unelevated terminal with a user-owned NTFS directory. The smoke
installs Studio and a new app offline, records toolchain paths and versions,
verifies the embedded framework pin, and compares protected file digests before
and after loading Development and Production snapshots with `--print`. Also start the installed interactive server and open the app in a browser. Snapshot mode alone skips interactive server startup. Keep its `evidence.jsonl`
with the archive SHA-256 digests and the exact starter commit. Record native or
emulated execution explicitly.

The [platform verification workflow](../../../.github/workflows/verify.yml)
checks lockfile metadata and documentation. The native and PostgreSQL jobs
read the starter repository and exact commit in `scripts/starters.json` before
preparing the app fixture and warming its npm cache. Keep the oldest eligible
Studio distribution, framework archive and starter commit when adding a
cohort. Use small fixtures for missing, partial, complete and ambiguous
prerequisites. Retire a cohort after documenting the last compatible
installation and a verified upgrade path.

### Two-release development qualification

The two-release qualifier exercises a specific mixed-runtime feature-adoption
fixture. It expects a historical Studio installation on Node 24, a candidate
Studio installation on Node 26 with a separate Studio and framework version,
and an embedded starter pinned to the historical framework. Use this fixture
for testing an eligible lockfile change, reviewed dependency activation,
compatible reopen, minimum Studio refusal and rollback to the saved version.
Keep this fixture as historical compatibility evidence.

When the two fixture distributions and recorded digests are available, run:

```sh
npm_config_cache=/path/to/npm-cache /path/to/node26/bin/node scripts/qualify-retained-cohorts.mjs \
  /path/to/older-fixture-distribution.tar.gz "$OLD_STUDIO_SHA256" \
  /path/to/newer-fixture-distribution.tar.gz "$CURRENT_STUDIO_SHA256" \
  /path/to/node24/bin/node /path/to/node26/bin/node /path/to/new-evidence-directory
```

The driver checks both digests before creating the evidence directory, installs
the retained fixtures offline, and runs the project compatibility proof. It
stores the two install receipts in `old/` and `current/` and the project proof
in `qualification/`. The underlying
[project qualifier](../../../scripts/qualify-project-compatibility.mjs) accepts
existing installations followed by the Node 24 executable, Node 26 executable
and a new evidence directory.

## Contract-driven updates

1. Decide whether behavior, authority, identity, data flow, capability, enforcement or a public type changed. A private implementation cleanup often needs no wiki edit.
2. Find that contract's canonical page through the [router](../README.md) / [change-impact graph](../reference/change-impact.md).
3. Verify current source/symbols and update only affected facts, dependency links and workflow/extension steps.
4. If support changed, update [capabilities](../reference/capabilities.md); if a guarantee changed, update [invariants](../reference/invariants.md). Keep enforcement and limitations distinct.
5. Run the checker and applicable code checks; rerun the relevant [retrieval route](retrieval-checks.md). Record unverified external behavior without converting it into a guarantee.

Every Markdown page uses restricted YAML-style frontmatter: unique `id`, one-line `summary`, and nonempty `read_when`, `source`, `related` lists. IDs are stable graph identifiers. `source` paths are repository-relative and may name directories. `related` contains IDs; meaningful body links provide navigation. One concept has one canonical home; other pages summarize only enough to link there.

[check.mjs](../check.mjs) uses Node built-ins. It checks the schema, duplicate IDs, related-ID existence, source-path existence/containment, relative inline/reference Markdown links and Markdown heading anchors, and Markdown-page reachability from the router. It ignores fenced examples/external URLs and does not crawl all repository docs. It does **not** prove symbol semantics, evidence accuracy, diagrams, external links, or live integration behavior; source/symbol review remains human/agent work. Prefer simple relative links/ATX headings supported by the checker.

Existing [Studio design documents](../../framework-studio/README.md) retain detailed UI conventions and history; consult [Inspector interaction guidance](../../framework-studio/inspector-design.md) for visual controls. Use the source-linked capability matrix and current implementation to resolve conflicts with historical descriptions; don't propagate old roadmap statements as current behavior.


## Repository Markdown link validation

Run `python3 docs/check-links.py` from the repository root, or add `--json` for
machine-readable counts. [check-links.py](../../check-links.py) uses only Python 3.9+
standard-library modules, discovers its checkout from its own location and makes no
network calls. It checks authored Markdown across the repository, including hidden
agent/skill guidance. Dependencies, generated directories, caches, builds and the root
browser-output directory are excluded.

The checker validates local inline and reference links, file/directory existence and
Markdown heading or explicit HTML heading anchors. It ignores fenced examples,
frontmatter and inline code. It reports documents unreachable from the root README
or AGENTS as navigation observations; broken paths/anchors fail the command. External
links are counted but never fetched. Supported Markdown is intentionally bounded:
prefer ordinary relative destinations or angle-bracket destinations for paths with
spaces, rather than complex nested-link syntax or generated renderer-specific anchors.

This complements `node docs/aws-studio-knowledge/check.mjs`, which additionally
validates wiki metadata, related IDs, declared source paths and router reachability.
Neither checker proves command correctness, symbol semantics, external-service
behavior or historical claims; those require independent source review.

## Mermaid syntax validation

[check-mermaid.mjs](../../check-mermaid.mjs) validates repository Markdown diagrams
with the real Mermaid parser in an isolated Node/jsdom process. It leaves repository
dependencies and the lockfile unchanged and does not open a browser or send diagram
content to an external service. Install tooling once into a temporary directory
(network required), then run the check from the repository root:

```sh
mermaid_tools=$(mktemp -d "${TMPDIR:-/tmp}/aws-studio-mermaid.XXXXXX")
npm install --prefix "$mermaid_tools" --cache "$mermaid_tools/cache" --ignore-scripts --no-audit --no-fund mermaid@11.17.2 jsdom@26.1.0
node docs/check-mermaid.mjs "$mermaid_tools"
```

The check itself is offline. It scans the Markdown files returned by `rg --files`
(excluding ignored files and dependencies), checks standard triple-backtick `mermaid`
fences, reports file/line/type and rejects an intentionally malformed control first.
It exits unsuccessfully if a diagram fails or none are found.

Parsing establishes syntax for the installed version, not readable layout, renderer
compatibility in every Markdown host, or architectural truth. Review edges against
source separately. Historical/proposed diagrams retain their explicit status and
must not be treated as the current implementation. Rendering in an isolated browser
is an additional check when visual layout or export quality matters.
