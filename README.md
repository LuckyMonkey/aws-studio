# AWS Studio

AWS Studio is a source-linked editor and operations interface for TypeScript applications
on AWS. The `aws-studio` release contains the framework, CDK constructs, local runtime
servers and command-line tools. Applications declare the resources and workloads that
Studio shows and that the framework runs.

The starter repository includes [Task Board](https://github.com/drmatt13/aws-studio-starter-projects/tree/main/task-board) with its own source and lockfile. An app installs its declared `aws-studio` release from the vendored archive.
Studio opens a single selected app and uses its physical release to evaluate declarations.
The platform checkout contains Studio and the release source.

![Studio, framework, starter repository, and independent app with separate Node runtimes](framework-overview.svg)

[Product and architecture overview](docs/AWS-STUDIO.md) · [Documentation](docs/README.md) · [Knowledge router](docs/aws-studio-knowledge/README.md)

## Install and open Studio

Download the [latest published Studio release](https://github.com/drmatt13/aws-studio/releases/latest), verify the SHA-256 checksum and extract the distribution. Open a terminal in the extracted `aws-studio` directory. You need Git, Node.js and npm to get started.

```sh
npm run studio
```

Choose a starter by number, name your app and choose an existing parent directory outside Studio. Confirm the destination. Studio installs dependencies, initializes a separate Git repository and prints a local URL. Open that URL in your browser. If port 4590 is busy, Studio automatically selects a free port. Use `--port` to require a specific port.

The picker reads the [starter catalog](https://github.com/drmatt13/aws-studio-starter-projects) on each launch. It uses the same commit to read the list and create your app. The distribution includes Task Board for offline creation. A first run usually needs internet access for the pinned Node/npm pairs and packages.

To open a trusted project directly, use either form.

```sh
npm run studio -- --project "../projects/my-app"
npm run studio "../projects/my-app"
```

Explicitly opening a clean checkout installs its locked dependencies and executes npm lifecycle scripts, including database client generation. Review unfamiliar projects before opening them. An existing installation is preserved. For incomplete installations, check the project and run `npm ci` yourself. Relative paths start where you ran the command. Interactive launch creates missing CDK environment files from the app templates and preserves existing ones.

### Create an independent project

Pass a new or empty project directory whose parent exists. In a terminal, Studio shows the starter catalog and asks only which starter to use. Scripts without a terminal, and runs with `--print`, use the pinned default starter.

```sh
npm run studio -- --create-project "../projects/my-app"
```

Use `--name` to specify a different package and deployment name. Use `--print` with a project path for a JSON snapshot. Without an interactive terminal, supply a project or creation path.

## Run Studio from source

Clone the source and run the same launcher. The interactive picker works without a separate starter checkout.

```sh
git clone https://github.com/drmatt13/aws-studio.git
cd aws-studio
npm run studio
```

Studio prepares its own locked host dependencies and locates or downloads supported Node and npm versions independently for Studio and the app. On Windows, use an unelevated terminal and local NTFS checkouts. Source review and architecture inspection work without AWS credentials or Docker.

[Quick Start](QUICKSTART.md) · [Supported development hosts](docs/DEV-DEPLOYMENT.md#supported-development-hosts)

## Work on an application

Run application commands from the opened application's root. The app owns
`framework.config.ts`, its CDK entry point, workloads, database schema and client.
Read its `AGENTS.md` and the guides under `node_modules/aws-studio/docs/`. The latest
source copies of those guides cover framework declarations, development,
production deployment and typed data features. [Documentation index](docs/README.md)

Studio saves reviewed changes in the selected app. The app's private inputs and
operational state stay with it, including the `.cache/framework-studio/` state
directory. AWS operations require authorization and an AWS profile for the target.
Local application compute uses Docker with Linux containers.

## Work on Studio and the release

| Location | Responsibility |
| --- | --- |
| `client-app/` | Studio UI, local host, source inspection and operational controls |
| `packages/aws-studio/` | Release source, public exports, generic CDK, runtime servers and CLI |
| `scripts/` | Release packaging, test starter selection, dependency bootstrap and lockfile checks |
| `docs/` | Product documentation, package guides and linked source evidence |

For platform development, clone both repositories side by side with full
history. From the parent folder, use Node 24.22.2 and npm 11.19.1.

```sh
git clone https://github.com/drmatt13/aws-studio.git
git clone https://github.com/drmatt13/aws-studio-starter-projects.git
cd aws-studio
node scripts/bootstrap-test-peer.mjs
npm ci
npm run test:quick
npm run build
npm run typecheck
```

If you already cloned both repositories, start at `cd aws-studio`. Run the
bootstrap even if you previously opened Studio. It prepares the generated
types from the pinned starter that the framework needs for type checking.
Run `npm test` for the fast tier of every suite, about two and a half minutes
on a recent Mac. Run `npm run verify` for the full local suites. To open Task Board directly,
run `npm run studio -- --project ../aws-studio-starter-projects/task-board`.
Use the picker to create an independent app for your own changes.

Studio 1.1.0 bundles framework 1.1.0. Existing apps can open on 1.0.0 and keep their lockfile, local changes and review records. To use the updated GraphQL authorization APIs, [review the framework upgrade](QUICKSTART.md#adopt-a-framework-capability). New Task Board apps use the new framework, record their starter origin and begin with their own [GraphQL review](QUICKSTART.md#use-the-agent-with-the-opened-project).

Use `npm run pack` for a new framework build. For a host-only update, pass the original vendored archive to `npm run pack:studio -- <destination> <archive>`. Only the [release qualification workflow](docs/aws-studio-knowledge/guides/verification-and-maintenance.md#qualify-studio-and-framework-releases) promotes a tested candidate.

### Check contracts from a development checkout

When your app uses the framework pinned in `scripts/studio-release.json`, use the
following launcher to pair the current Studio UI with that exact released checker.
The source checkout can have a newer checker even at the same version.

```sh
npm run studio:pinned -- --project ../aws-studio-projects/my-app
```

After saving Prisma or Access Graph edits, open **GraphQL → Update contract**
to regenerate and check the chain without Codex. See [Data features](docs/DATA-FEATURES.md)
for new private tables, API and client decisions, approvals and migration planning.

This uses the two prepared repositories above. It reads the framework archive
from the pinned starter commit, checks its integrity and builds a local distribution
on first use. Subsequent launches reuse it under `.cache/studio-pinned/` until
Studio inputs change. Close an old installation before removing its cache directory.
The app keeps its own runtime, framework and reviews. For a different checker,
use the corresponding Studio distribution. Ordinary `npm run studio` still uses
the development sources. If Coding reports an older pinned agent host, finish
retained work and use **Restart agent host** in the matching installation.

Platform integration tests prepare the recorded starter with a physical development
release and use an isolated copy when a test changes app source or state. Run app
generation, deployment and Contract Chain commands inside an independently installed
app. A pending Contract Chain result requires explicit review, and verification
preserves all receipts. Release and fixture checks work offline.

For development verification and release packaging, use a local
[starter catalog](https://github.com/drmatt13/aws-studio-starter-projects) with the
commit in `scripts/starters.json`. Follow the verification guide to prepare the
recorded fixture and install the platform dependencies with the workspace pins.

[Repository map](docs/aws-studio-knowledge/REPOSITORY-MAP.md) · [Verification and maintenance](docs/aws-studio-knowledge/guides/verification-and-maintenance.md)
