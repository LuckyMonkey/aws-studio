// Test files kept out of the fast `npm test` tier, with the measured cause.
// Times are summed per file on an 11-core Mac running eight files at once
// (2026-12-18). Each entry is a defect to fix, not a category to grow: once a
// file runs in a few seconds, delete its entry so `npm test` covers it again.
// `npm run test:slow`, `npm run verify` and release qualification run these.
export const slowTests = {
  // Real offline `npm ci` in two candidates, full content fingerprints of the
  // 2.1 GB starter tree and a dependency re-clone after every lockfile change.
  "client-app/test/creation.test.ts": "Real workspace installation for each created container or agent; ~25 min on Linux CI.",
  "client-app/test/editing-lifecycle.test.ts": "Real workspace installation for each container, agent or tool edit; ~40 min on Linux CI.",

  // Each reference review builds new TypeScript language services, including
  // the CDK project's aws-cdk-lib declarations, in a new worker process.
  "client-app/test/resources.test.ts": "Repeated TypeScript reference reviews; over 45 min locally, hitting the 120 s review limit.",
  "client-app/test/naming-batch.test.ts": "Repeated TypeScript reference reviews; ~370 s.",
  "client-app/test/naming-source.test.ts": "Repeated TypeScript reference reviews; ~340 s.",
  "client-app/test/naming-compatibility.test.ts": "Repeated TypeScript reference reviews; ~85 s.",

  // Each reviewed source edit reloads real dev and prod evaluator processes.
  "client-app/test/transaction.test.ts": "About 60 source edits with evaluator reloads; ~8.5 min on Linux CI.",
  "client-app/test/tags-source.test.ts": "About 45 source edits with evaluator reloads; ~3.6 min on Linux CI.",
  "client-app/test/private-dns.test.ts": "Source edits with evaluator reloads; ~90 s.",
  "client-app/test/trigger-removal.test.ts": "Source edits with evaluator reloads; ~90 s.",
  "client-app/test/input-choices.test.ts": "Source edits with evaluator reloads; ~85 s.",
  "client-app/test/snapshot-recovery.test.ts": "Source edits with evaluator reloads; ~85 s.",
  "client-app/test/trigger-services.test.ts": "Source edits with evaluator reloads; ~75 s.",
  "client-app/test/triggers.test.ts": "Source edits with evaluator reloads; ~70 s.",
  "client-app/test/ownership.test.ts": "Source edits with evaluator reloads; ~70 s.",
  "client-app/test/database-placement.test.ts": "Source edits with evaluator reloads; ~65 s.",
  "client-app/test/deploy-conditions.test.ts": "Source edits with evaluator reloads; ~55 s.",
  "client-app/test/resource-access-review.test.ts": "Source edits with evaluator reloads; ~40 s.",
  "client-app/test/database.test.ts": "Source edits with evaluator reloads; ~25 s.",

  // The whole Studio renders in JSDOM for every test.
  "client-app/test/isometric-ui.test.ts": "About 95 tests that each render the whole application in JSDOM; ~390 s.",
  "client-app/test/draft-ui.test.ts": "About 110 whole-application JSDOM tests, some with evaluator reloads; ~230 s.",
  "client-app/test/database-workbench-ui.test.ts": "About 25 whole-application JSDOM tests; ~40 s.",
  "client-app/test/infrastructure-ui.test.ts": "Whole-application JSDOM tests with evaluator reloads; ~30 s.",
  "client-app/test/graphql-chain-ui.test.ts": "About 60 whole-application JSDOM tests; ~27 s.",
  "client-app/test/startup-ui.test.ts": "One whole-application JSDOM startup test; ~27 s.",
  "client-app/test/hover.test.ts": "Scene builds over a real evaluated snapshot; ~23 s.",

  // Real host, worker and server processes with startup and stop deadlines.
  "client-app/test/server-lifecycle.test.ts": "Real Studio server starts and stops; ~125 s.",
  "client-app/test/agent-contract-runtime.test.ts": "Fingerprints every byte of the shared 2.1 GB test dependency tree; ~120 s.",
  "client-app/test/graphql-chain-worker.test.ts": "Real Contract Chain worker processes; ~95 s.",
  "client-app/test/deploy-service.test.ts": "Real development lifecycle processes and watch deadlines; ~75 s.",
  "client-app/test/frontend-release.test.ts": "Real publication processes; ~70 s.",
  "client-app/test/agent-runtime-release.test.ts": "Real pinned agent host starts; ~30 s.",
  "client-app/test/operations-process.test.ts": "Real operations worker and coordinator processes; ~28 s.",
  "client-app/test/agent-runtime-upgrade-ipc.test.ts": "Real agent host upgrade over IPC; ~28 s.",
  "client-app/test/agent-runtime-client-startup.test.ts": "Real agent host starts and recovery; ~24 s.",
  "client-app/test/local-runtime-host.test.ts": "Real local runtime host and watcher processes; ~23 s.",

  "packages/aws-studio/test/cdk/deployment-plan-apply.test.ts": "Deploy CLI runs with real offline CDK synthesis; ~90 s.",
};
