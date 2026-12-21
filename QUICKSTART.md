# Quick Start

[Download and install AWS Studio](README.md#install-and-open-studio) or [run it from source](README.md#run-studio-from-source).

## Create a project

Run `npm run studio`, select **Task Board**, then enter your project name and the parent folder. Confirm the path to create and open the app. To name the folder up front, pass it on the command line. In a terminal, Studio lists the starters and asks only which one to use. The folder name becomes the project name unless you add `--name`.

```sh
npm run studio -- --create-project "../projects/my-app"
```

Without an interactive terminal, or with `--print`, the same command uses the pinned default starter. The parent folder must exist. For offline setup, use the distribution with the runtime pairs and npm packages already cached.

## Open a local project

```sh
npm run studio -- --project "../projects/my-app"
```

For a clean trusted checkout, Studio runs `npm ci` with the app's runtime and install scripts. You can also pass the path directly. Automatic installation does not apply to an implicit working-directory selection or `STUDIO_PROJECT`.

Open the printed loopback URL. Select **Development** or **Production** and inspect
workloads, resources and their source. Reviewed changes save to the selected
project. Concurrent source changes expire reviews. Preserve the project's
`.cache/framework-studio/` directory when inspecting interrupted work.

## Use the agent with the opened project

Open **Agent** on the bottom bar. **Context** shows the Sightline evidence for
your current selection. Use **Conversation** with an available, signed-in local
provider CLI, or **Coding** to prepare a task and review its proposed source
changes. GraphQL's **Draft full contract task** opens the same Coding workflow.
**Activity** lists Studio operations independently of provider availability.
[Local agent setup and review](docs/framework-studio/local-agent-lab.md)

A new Task Board project records its creation source in
`aws-studio.starter.json` and starts with an unreviewed `graphql-chain.review.json`.
Commit both with the app. Open **GraphQL → Schema** and choose **Check again**.
Inspect the API, Codegen and client evidence in order, then record only the
reviews you accept for this app. Run `npm run verify` inside the app. Pending
approval exits 1 and must be resolved before relying on a passing full Coding check.

After saving changes in **Database → Schema**, choose **Continue contract update**
to open GraphQL and check the saved source. For a new app that already passes every check, choose
**Record reviewed baseline**. To carry an edit through the remaining stages,
choose **Propagate with agent**. Enter the intended behavior and supporting
evidence, then choose **Start propagation**. Review the diff and checks in Coding.
**Approve and apply** saves the candidate and rechecks the checkout before recording
approval. Run `npm run contract:check` in the app to confirm. For physical storage
changes, use **Plan migration** to review the offline migration package. GraphQL
shows its coverage separately. Run `npm run verify` for full application checks,
including tests that replay migrations. Database application and deployment are
separate operations.

For an existing 1.0.0 project, keep your original framework, receipts and lock.
Opening it never infers starter history. If its original template decisions
are stale, use the same explicit review steps. No migration or deployment is
required to open the project.

## Adopt a framework capability

Use the creator and review its source diff. For an HTTP Lambda, choose **GET**
and **Also register HEAD** to route both methods to one handler. **Use existing
code** can register a developer-owned handler. Studio includes the framework
archive, pin and lockfile in the same review when the project needs the upgrade.
Use **Review framework upgrade** from the app name to review the bundled release
explicitly. Ordinary compatible edits keep the current pin. Commit the reviewed
files with the new vendored archive so another clone can install the same release.
Studio extends the starter's exact Git ignore exception for a new framework.

Framework 1.1.0 adds [GraphQL access controls](docs/PRISMA-ACCESS.md) for
additional rows written by a mutation. To refresh authorization facts after
writes, pass a runtime factory to `createGraphQLAccessContext` as Task Board
does. Existing integrations can keep a fixed runtime. Review the source and
test both allowed and denied writes before removing app-specific guards.
The new contract verifier can flag older proof as stale. Keep the existing
receipts and review each affected stage before accepting new evidence.

If an installation is interrupted, run the Studio launcher with
`--project /path/to/projects/my-app --recover-upgrade` and follow its recovery
result before reopening. Add `--status` to inspect the journal without attempting
recovery. If recovery reports conflicting external changes and you decide to
retain the current files, use `--keep-current <id> <fingerprint>` with the values
from `--status`. Verify the retained installation and source before resuming work.
Keep the previous Studio distribution available for the saved project revision.

## Select a profile and review operations

Use **AWS profiles** to select the intended account and region, then use **CDK
environment files** to prepare the selected project's private inputs. Studio keeps
credentials in their native stores. AWS CLI v2 and account access are required for
AWS operations. [AWS connections](docs/framework-studio/aws-connections.md)

In **Deploy**, choose the intended target and profile. Review the plan and provide
the required authorization before applying. Cloud planning can read AWS and may
create review artifacts. Inspect any interrupted or uncertain operation before a
retry. [Planning and safety](docs/aws-studio-knowledge/deployment/planning-and-safety.md)

## Run the local app

Use **Start development** after completing the project's development prerequisites.
Local compute requires Docker with Linux containers and Compose Watch. Studio
coordinates the supported application services, and the database preflight
initializes proven empty local PostgreSQL storage. Review pending migrations in
**Database** and use **Activity** to inspect operations.
[Development](docs/DEV-DEPLOYMENT.md#start-development)

Run build, code generation and application verification from the app root. For
platform changes, use `npm run build` and `npm run verify` from the platform root.
[Platform verification](docs/aws-studio-knowledge/guides/verification-and-maintenance.md)
