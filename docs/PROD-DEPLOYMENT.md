# Production

This guide owns first deployment, subsequent releases, custom domains/Google setup,
and teardown. Run these commands from the independent application root with its pinned framework. Replace placeholders and use the
intended account/profile/region. [Framework](FRAMEWORK.md) explains configuration semantics;
[Database](DATABASE.md) owns migration commands.
Read [the operational lifecycle](aws-studio-knowledge/deployment/lifecycle.md) for
the distinction between source review, infrastructure apply, database application,
identity administration and frontend publication. Each has its own destination and approval.

## Before deployment

In Studio, choose **Production** and a profile for the declared account. When the
stage omits its region, Studio uses the profile's region. On **Deploy**, choose
**Synthesize**, open **Review plan**, then choose **Prepare change sets** for a
ready template. This prepares a new review in AWS. Review the change sets before
confirming deployment. **Destroy…** uses the same stage, account and region and
requires its own review and typed deployment name.

Install dependencies with npm ci and verify the account with aws sts get-caller-identity.
A production deployment is a stage declared in `cdk-app/cdk.json`, with the account it is
pinned to and its own inputs file. It deploys as `<app>-<stage>`, the app being named by
`framework:app` and identified by `framework:appId`, which never changes:

```json
"framework:app": "my-app",
"framework:appId": "<a UUID, generated once>",
"framework:targets": {
  "prod": { "account": "<12-digit id>", "region": "us-east-1", "inputs": "cdk-app/.env.prod" }
}
```

The `prod` stage deploys as `my-app-prod`, and every stack is tagged with the app id and its
stage. A stage deployed under another name keeps it with `"deployAs": "<that name>"`. Renaming
the app in Studio adds that itself for a production stage AWS shows deployed, and deploying a
new production deployment is refused while the same app's stage is deployed here under another
name, so a live production never moves by accident. A second production is another stage.

Every command states production with `-c prodDeployment=true`; with one production target
declared it is selected automatically, and `-c deployment=<name>` picks among several. A synth
for any other account than the pin is refused. Create the inputs file from
the production template (`cdk-app/.env.prod.template` in the app) as `cdk-app/.env.prod` (or generate
it from Studio's CDK environment files island), preserving existing configuration rather than
blindly overwriting it. Development keeps its own file (`cdk-app/.env.dev`), so the two never
share settings or secret values. Set:

- USE_FRONTEND_CUSTOM_DOMAIN=false to use the generated HTTPS CloudFront hostname,
  or true with FRONTEND_URL and FRONTEND_CLOUDFRONT_CERTIFICATE_ARN for a custom domain.
- Optional Cognito custom-domain/certificate pair and Google credentials.
- Resource-specific retention in `framework-config/deployment/stateful-resources.ts`, independently
  for database/Cognito and dev/prod. Missing policies inherit RETAIN_STATEFUL_RESOURCES;
  its resolver still defaults to false. Use retain when
  Cognito/RDS data and the database secret must survive stack removal. Either way the
  database keeps DATABASE_BACKUP_RETENTION_DAYS of automated backups (7 by default), and
  deleting it without retention leaves a final snapshot.
- COGNITO_SES_FROM_EMAIL, an address or domain already verified in Amazon SES. Cognito's
  built-in sender stops after about 50 messages a day, which ends sign-up verification and
  password reset for everyone; synth warns while it is unset.
- The `inputs.enableWebSocketApi` catalog selector controls the WebSocket handlers
  and authorizer. It reads `ENABLE_WEB_SOCKET_API` from the selected inputs file, defaulting
  to `true`; set it to `false` in production's file to disable them.
  Also configure any cloud-enabled workload inputs. The example service is local-only;
  the example agent currently declares `deploy: "both"`, so production includes its
  AgentCore resources and tools. SKIP_EMAIL_VERIFICATION is
  refused in production.

Both hostname choices serve the frontend and same-origin /api, with Cognito callback,
logout and trusted-origin settings matching that frontend. For a deployment without
owned domains, set USE_FRONTEND_CUSTOM_DOMAIN=false and USE_COGNITO_CUSTOM_DOMAIN=false;
no domain name or ACM certificate is required. Use the website stack's CloudFrontUrl output
to open the deployed client after publishing it. A generated-domain deployment populates
CloudFront's routing store automatically during deployment; there is no separate setup command.

A deployment never changes mode: deploy refuses a dev synth over a production deployment's
stacks (and the reverse), so development always runs under its own name.

```powershell
npm --workspace client-app run build
npm run verify
npm --workspace cdk-app exec -- cdk synth -c prodDeployment=true --profile <PROFILE> --quiet
npm --workspace cdk-app exec -- cdk diff -c prodDeployment=true --profile <PROFILE>
```

Review resource replacements, IAM, networking, and retention before deploying. The
database is private: it sits in the isolated subnets of the framework network, is not
publicly accessible, and admits only workloads that declare `database: true`. They log in
with IAM as `app_user`, each signing a short-lived token, over TLS verified against the
Amazon RDS certificate authorities; no workload holds a database password. Nothing outside
the VPC reaches it, your machine included, which is why migrations run as a task. See
[Framework](FRAMEWORK.md#network-and-database).

## Database infrastructure

The production template documents all `DATABASE_*` inputs. The resolver accepts the same
camelCase context keys, such as `-c databaseInstanceClass=db.m7g.large`, with context taking
precedence over environment and defaults. Defaults retain the existing small deployment:
PostgreSQL 16, db.t3.micro, gp2, 20 GiB, a 100 GiB autoscaling ceiling, seven-day backups,
one writer, no Proxy, no replicas and no log exports.

For an application that must survive an AZ outage, enable `DATABASE_MULTI_AZ` and choose
an instance sized for its measured load; the small default is not a capacity recommendation.
Choose **Keep database** in Studio or set `prod.database.retention` to `"retain"` in
`framework-config/deployment/stateful-resources.ts` to keep the writer after stack removal.
Deploy that policy before teardown. The reference starter selects a final snapshot by default.
`RETAIN_STATEFUL_RESOURCES` supplies the fallback when the source has no explicit policy.
Set `prod.database.deletionProtection: true` to protect the managed writer while retaining
the final-snapshot teardown policy. Leaving deletion protection unset follows the historical
retention behavior. A final-snapshot teardown requires separately reviewing and deploying
disabled deletion protection. The teardown guard checks the live writer before deleting stacks.
Multi-AZ provides a standby for failover. Add `DATABASE_READ_REPLICA_COUNT` (0–15) to scale
explicit replica reads; backup retention must be positive. Replicas inherit writer storage
and encryption and can override class and Multi-AZ independently. Initial allocation inherits
the writer's actual size, including previous autoscaling; subsequent storage autoscaling is
independent on each instance with the configured ceiling. Retained replicas have
deletion protection; unretained replicas are deleted without a final snapshot. CloudFormation
documents replica deletion-policy limitations: treat writer backups as the recovery source
and keep replica deletion protection enabled when removal must be prevented. See the
[DBInstance reference](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-rds-dbinstance.html#cfn-rds-dbinstance-sourcedbinstanceidentifier).

`DATABASE_STORAGE_TYPE` accepts gp2, gp3 or io2. gp3 is a useful choice for new deployments;
custom PostgreSQL gp3 IOPS/throughput starts at 400 GiB. io2 requires explicit IOPS and at
least 100 GiB. `DATABASE_MAX_ALLOCATED_STORAGE_GIB=0` leaves autoscaling off on a new instance.
For an existing writer with autoscaling, disable it through a separately reviewed RDS change
using its live allocated storage before removing the ceiling in source. An enabled ceiling
must be at least 10% above allocated storage. Storage cannot shrink. Deploy planning and
apply check changed managed database settings using RDS orderability in the selected region.
The deployment role needs `rds:DescribeOrderableDBInstanceOptions`; storage changes need
physical stack resource and live DB inspection. Regional orderability is one check and live
topology qualification is separate. Consult the
[AWS storage rules](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html).

`DATABASE_ENGINE_VERSION` accepts major or major.minor versions. Major upgrades require
`DATABASE_ALLOW_MAJOR_VERSION_UPGRADE=true` and a reviewed compatibility plan.
`DATABASE_AUTO_MINOR_VERSION_UPGRADE=true` retains current behavior. Optional UTC backup
and weekly maintenance windows must last at least 30 minutes and not overlap. When
`DATABASE_APPLY_IMMEDIATELY` is omitted, CloudFormation defaults it to true. Set it explicitly
to false when supported updates should wait for the maintenance window. Some changes take
effect immediately. The deployment review calls out the scheduling policy for changed writer
settings. Maintenance, scaling and failover can
interrupt connections, including with Multi-AZ and Proxy. Review replacements and pending
modifications in the deployment diff and RDS console before a release.

`DATABASE_PROXY_ENABLED=true` routes application writers through an additional billed
service with end-to-end IAM and TLS. Bootstrap and migrations remain direct; replicas also
remain direct. Its default limits are 90% of database connections, 15 seconds borrowing
timeout, and 1800 seconds client idle timeout. Reserve database headroom for direct clients
and monitor pinning before relying on multiplexing. No database password reaches workloads.
`DATABASE_CLOUDWATCH_LOGS_EXPORTS=postgresql,upgrade,iam-db-auth-error` enables optional logs with configurable
retention (30 days by default). Development ignores these provisioning options and creates
no RDS, replicas or Proxy.

Monitor RDS `DatabaseConnections`, `CPUUtilization`, `FreeableMemory`, `FreeStorageSpace`,
I/O latency and storage headroom; replicas' `ReplicaLag`; and Proxy
`DatabaseConnectionsCurrentlySessionPinned`, `DatabaseConnectionsBorrowLatency`,
`ClientConnections` and `DatabaseConnections`. Alert thresholds depend on measured workload,
instance capacity and freshness requirements. Include all warm environments and both pools
when setting application connection limits.

### Starting settings for a new production target

Choose an orderable instance class and storage size based on load and recovery requirements.
For a new workload that needs Multi-AZ failover, import `DATABASE_PRODUCTION_SETTINGS_V1`
from `aws-studio/config` and pass it as `settings` in `defineDatabase`. Review sizing for the
selected target before deployment. The preset resolves to the following source values. Use
the literal form when you want Studio to edit individual fields in reviewed source.

```ts
settings: {
  engineVersion: "16",
  instanceClass: "db.m7g.large",
  storageType: "gp3",
  allocatedStorage: 100,
  maxAllocatedStorage: 500,
  multiAz: true,
  backupRetentionDays: 14,
  applyImmediately: false,
  logExports: ["postgresql", "upgrade", "iam-db-auth-error"],
  logRetentionDays: 30,
}
```

Set `prod.database` lifecycle policy to `{ retention: "remove", deletionProtection: true }`
for ongoing protection with a separately authorized final-snapshot teardown. Choose `retain`
if the plan is to reconnect the original writer. These choices are explicit source changes.
Existing source and deployment overrides can continue to select the prior settings.

To create writer CPU and free-storage alarms, set `monitoring: { alarmTopicArn }` in the
managed declaration with your team's existing standard SNS topic in the target account
and region. Optional `lowStorageGiB`, `lowMemoryMiB`, `maxConnections` and
`replicaLagSeconds` thresholds reflect measured workload needs. A replica lag threshold
adds an alarm per configured replica. Configure delivery and database event notifications
with the topic owner and verify a test notification. Use
[CloudWatch Database Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Database-Insights.html)
for performance diagnostics where supported. Track acquisition, query and timeout rates
at the application. Put master-secret rotation under a named owner.
Generated bootstrap credentials have no rotation schedule in the factory. AWS-managed
master credentials have topology limits for PostgreSQL replicas and Blue/Green Deployments.
[AWS credential management limitations](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html#rds-secrets-manager-limitations)

Offline tests and synth verify the graph, not live connectivity or failover. After a separately
authorized deployment to the intended environment, validate:

1. Invoke a declared writer workload, confirm IAM login/TLS and a query succeeds, and check
   an undeclared workload has no connection permission or network path.
2. Invoke an explicit reader workload with replicas configured, record the selected endpoint,
   perform a writer update, and observe its eventual appearance and replica lag. Use the
   writer for immediate consistency. Do not inject faults into production without authorization.
3. With Proxy enabled, confirm application writers use Proxy and migrations use the direct
   endpoint. Under an approved representative concurrency test, measure borrowing latency,
   backend connections and session pinning; inspect logs for authentication failures.
4. In an explicitly authorized test environment, request a Multi-AZ failover, observe the
   writer endpoint, connection interruption and recovery, and verify application handling.
   Transactions can fail; this framework adds no query or transaction retries.

Aurora, named databases, cross-region replication and automatic read routing are later
extensions. The managed factory provisions one logical PostgreSQL database. Database names
and custom parameter groups belong in application CDK source.

## Custom domains and sign-in providers

Cognito and frontend custom-domain inputs apply to production. Existing development
deployments created before that rule can still own a custom Cognito domain.
Switching them to the generated domain changes hosted-login/federation URLs and
can remove the custom-domain CloudFront output. The deployment wrapper refuses a
direct transition; use a new saved plan with the explicit authentication
consequence and typed deployment-name approval. Source approval and synth alone
do not authorize that migration. See the [compatibility guard](framework-studio/identity-and-domains.md#production-domain-intent).

For a custom frontend or Cognito hostname, issue a matching ACM certificate in us-east-1
in the deployment account. Keep its DNS validation records and wait for ISSUED. The
Cognito custom-domain parent must resolve before creation. See
[AWS Cognito custom-domain requirements](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-add-custom-domain.html).

For a new domain whose parent/apex does not resolve, bootstrap the frontend distribution:

1. Temporarily set USE_FRONTEND_CUSTOM_DOMAIN=false, preserving the configured values.
2. Deploy the production resources with USE_COGNITO_CUSTOM_DOMAIN=false too:

   ```powershell
   npm run deploy:resources -- --all -c prodDeployment=true --profile <PROFILE>
   ```

3. Read its CloudFrontDomainName output and point the apex to it with your provider's
   alias/flattened record. Keep records DNS-only for this documented configuration.
4. Confirm the parent resolves, then restore USE_FRONTEND_CUSTOM_DOMAIN=true and the
   intended Cognito custom-domain setting, and deploy again. Existing distribution and
   user-pool identities are preserved when changing hostname settings.

This uses the actual distribution for parent DNS instead of a documentation-only IP.
For first-time Cognito custom-domain creation, do not point its hostname at the frontend
or an old CloudFront distribution. Create the Cognito DNS alias after deployment returns
its own target. A conflicting distribution/DNS alias can cause a generic InvalidRequest;
see [AWS's CloudFront troubleshooting](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/troubleshooting-distributions.html).

The framework federates Google, Microsoft and Meta sign-in
(`framework-config/auth/sign-in-providers.ts`).
Each is optional and set per environment in `cdk-app/.env.<mode>`: a provider is built when its
file sets all of its lines, left out when it sets none, and a partly set one stops synthesis.
Client secrets are catalog secrets that `npm run deploy:resources` uploads; the template carries
only a reference. Register the CognitoStack `OAuthProviderRedirectUri` output with each provider,
and keep it distinct from the app callback:

| Purpose | Example |
| --- | --- |
| Provider redirect URI (Google, Entra, Meta) | https://auth.example.com/oauth2/idpresponse |
| Cognito app-client callback | https://example.com/auth/callback |

With a generated Cognito domain, use that domain in the provider URI.

- **Google** (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`): a Web application OAuth client. If its
  consent screen is in testing mode, include the intended test accounts.
- **Microsoft** (`MICROSOFT_CLIENT_ID`, `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_SECRET`): a
  single-tenant Entra app registration. The tenant ID is the directory GUID; `common`,
  `organizations` and `consumers` are refused, because Cognito trusts one issuer. Add the
  `email`, `given_name`, `family_name` and `xms_edov` optional claims to its ID token: Cognito
  maps `xms_edov` to `email_verified`, and without it every Microsoft identity is refused as
  unverified. Entra client secrets expire; rotate the value and deploy before they do.
- **Meta** (`META_APP_ID`, `META_APP_SECRET`): a Meta app with Facebook Login and the `email`
  permission, listing the redirect URI as a valid OAuth redirect URI. Facebook Login returns only
  confirmed addresses but no claim saying so, so the `cognito-pre-token-generation` trigger marks
  a Facebook user's email verified in its ID token.

Only Google identities link to an existing account with the same verified email; Microsoft and
Meta identities always sign in as users of their own. CognitoStack's `SignInProviders` output
becomes the client's `VITE_SIGN_IN_PROVIDERS` on export, so the login page offers exactly the
deployed providers. Start real sign-in from the application's login button so state and PKCE are
present. Auth implementation details live in [Framework](FRAMEWORK.md#authentication).

## Deploy

```powershell
npm run deploy:resources -- --all -c prodDeployment=true --profile <PROFILE>
```

The command validates the synthesized graph and target account, resolves existing managed
secrets, uploads supplied changes, and deploys that assembly with complete ARN parameters.
It validates all required inputs and secret ownership before uploading. Secret names are
preserved and removed declarations never delete secrets. A failed deployment reports any
secret updates already performed. Synthesis and diff require no secret-binding file and
perform no uploads.

Before the first secret upload, deploy also checks what CloudFormation holds under the
deployment's name, and it refuses:

- a deployment that is currently dev mode;
- stacks without a framework identity;
- stacks whose identities disagree;
- a deployment still changing or awaiting recovery.

See [Development](DEV-DEPLOYMENT.md#first-setup) for the rules.

A production deploy also refuses `--hotswap`, `--hotswap-fallback`, `--no-rollback` (`-R`),
`--express`, `--yes` (`-y`) and `--require-approval never`. Hotswap, express and no-rollback
deploys skip CloudFormation's safety. The approval flags would accept IAM and security
changes nobody reviewed. For a reviewed production deployment, plan first and apply exactly what was reviewed:

```powershell
npm run deploy:resources -- --all -c prodDeployment=true --profile <PROFILE> --plan .cache/plans/prod
npm run deploy:resources -- --apply .cache/plans/prod --confirm <NAME> --profile <PROFILE>
```

`--plan` synthesizes into the plan directory, runs every check, and prepares CloudFormation change
sets (which modify no resource) so the review shows CloudFormation's own replacement decisions. It
writes `plan.json`: per-resource changes, secrets by name, IAM broadening, exports other stacks still
import, container images, and what the review cannot know. A stack that imports from a stack the plan
creates is deferred until that stack exists. Planning needs every managed secret to exist: when one is
new, plan again with `--create-secrets`, which creates only the missing secrets. An existing secret
with a new value is not written while planning: it is updated when the plan is applied. `--apply`
refuses a plan older than a day, a plan whose stacks changed since the review, an obsolete change set,
or a secret whose authored value or Secrets Manager version changed since the review; consequential
production changes (removals, replacements, stateful resources, IAM broadening, exports in use, a first
deployment) need `--confirm <NAME>`. After deploying, AWS is checked: every stack must have completed
with this deployment's identity and the reviewed template. `--discard <dir>` removes a plan's change
sets and the empty stacks it created. [Deploy & Run](framework-studio/deploy-and-run.md) has the design.

Production deployment does not automatically export root .env or a local resource manifest. Retrieve
public deployment outputs directly from CloudFormation or the CDK deployment output:

```powershell
aws cloudformation describe-stacks --stack-name <DEPLOYMENT>-CognitoStack --query 'Stacks[0].Outputs' --region <REGION> --profile <PROFILE>
```

Use the same command for FrontendWebsiteS3Stack and RdsStack as needed. Their established
output names and stack identities are unchanged. Do not copy production outputs into the
development manifest. To export production frontend settings and public deployment outputs
without starting containers, run:

```powershell
npm run export:cdk-outputs -- --deployment <NAME> --profile <PROFILE>
```

The command detects the mode from deployed metadata. In production it writes
`.framework/prod/outputs.json` (public outputs, including the frontend bucket and
distribution used for publishing) and `client-app/.env.production.local`, which
`vite build` reads over `client-app/.env`. It never touches root `.env` or the development
resource manifest, which belong to local development. Both output files are ignored by Git;
no secrets are exported.

Client settings follow the saved mappings in `framework-config/client-environment.ts`,
editable through Studio's **Client environment** inspector. Each field has one shared
recipe or distinct `dev`/`prod` recipes; presence follows its sources, with no separate
inclusion toggle. Renamed fields keep both recipes. Standalone public values resolve
from their declarations. Environment-linked inputs use the selected target's inputs
file (conventionally `cdk-app/.env.prod`), independently of development inputs.
Export validates references before writing either output file; a missing required source
preserves the existing files. Applying a Studio mapping draft does not export or deploy.

For custom DNS, use the deployment output targets:

| Hostname | Target |
| --- | --- |
| Frontend origin | CLOUDFRONT_DOMAIN_NAME |
| Custom Cognito origin | COGNITO_DOMAIN_CLOUDFRONT_ENDPOINT |

These are different distributions. An apex needs an alias/flattened record; a subdomain
can use CNAME. Verify resolution and Cognito's domain state before browser testing:

```powershell
Resolve-DnsName example.com
Resolve-DnsName auth.example.com
aws cognito-idp describe-user-pool-domain --domain auth.example.com --region <REGION> --profile <PROFILE>
```

### Production stack hooks

Production deployment reviews list the enabled post-create and post-modify hooks.
Studio and `deploy:resources --all` invoke the matching Custom Resource Lambdas
after verifying a changed deployment. Continue any deferred stages from the same
checkout to preserve the initial create operation ID. If a hook fails, inspect its
recorded result and CloudWatch logs. Infrastructure remains applied and verified.

The teardown review lists the deployed pre-delete hooks. They run before any
stack is deleted or termination protection changes. If a hook fails, inspect
the result before retrying the reviewed teardown. The operator's AWS principal
needs `lambda:InvokeFunction` on the configured functions or aliases.

## Database release

**Check the installed command and deployed task before using these examples.** Historical pre-release archives, including a different build labeled 1.0.0, dispatch `db:migrate:cloud` to a generic task runner. The older starter task can apply migrations without reviewed input. Keep production DB commands disabled on those combinations. Before deployment verify that its installed CLI dispatches to the reviewed production migration command, its framework declares `production-database-review`, and the deployed task image is the expected writer-capable revision that refuses a missing review request. The current Studio host needs the matching production migration export as well. Record the candidate's digests and use its qualified procedure. A package version string or `--print` result alone provides insufficient evidence.

Review the planned migration and compatibility with both old and new application versions.
For changes requiring staged rollout or backfill, choose that order before deployment;
a universal deploy-then-migrate sequence is not safe for every schema change. On first
installation, the schema must exist before sign-up/sign-in provisions an application user.

Plan and review committed migration source offline first. In Studio, use the
production Database status workflow. In a terminal or CI, use the same reviewed
VPC task through the named production deployment. The first command reads schema
metadata and writes a private plan for review. It starts one billed Fargate task.
Review its SQL, migration source, and immutable RDS writer before the second
command authorizes application. [Database](DATABASE.md#changing-storage)

```sh
npm run db:migrate:cloud -- plan --deployment <DEPLOYMENT> --profile <PROFILE> --out <PLAN_FILE> --confirm "Inspect <DEPLOYMENT>"
npm run db:migrate:cloud -- apply --profile <PROFILE> --plan <PLAN_FILE> --confirm "Apply <DEPLOYMENT>"
```

Use `Initialize <DEPLOYMENT>` when the plan confirms empty database initialization.
CLI plans expire after 30 minutes and must be handled as private artifacts. Use the named, verified operator profile for deployment. Any separately approved CI role must have its account, role and region verified for that target before invoking the command. The apply command resolves the
deployment from the plan and rechecks the account, source, deployed task revision,
networking and exact live writer before submitting. It records the submission
under `.cache/aws-studio/production-database` before launch. To inspect a submitted
task after interruption, use the same checkout and plan:

```sh
npm run db:migrate:cloud -- status --profile <PROFILE> --plan <PLAN_FILE>
```

Studio's Database status offers the reviewed VPC-task path: select the named production
deployment/profile and check the destination using read-only AWS metadata. The exact
stack-owned task definition, account, region, cluster, subnets/security groups, public-IP assignment and billed Fargate effects appear before a typed
`Inspect <deployment>` approval launches read-only inspection. This requires deploying the
task with reviewed protocol v1 and its writer-identity capability. Update the
project's framework and deploy the new task independently when either is missing.
Studio and the reviewed CLI refuse older tasks before launch. The task itself
requires a reviewed input. Inspection returns the canonical path and SQL. A second typed
`Apply <deployment>` approval launches a separate task bound to the exact review digest,
authored source/image inputs, full marker/ledger state, immutable RDS writer and database name. That task rechecks
historical physical storage on the same transaction under canonical advisory locks before
DDL. Task placement uses the declared VPC networking and may assign a public IP; the database remains private/IAM authenticated. Preparation and application bind the full launch/log descriptor, so changed networking/cluster/logs require a new review. Inspecting, source application, infrastructure deployment and database application are
separate actions. Review application compatibility and data consequences before approval.
For a private migration task, set `cloud.subnet` to `"private"` in its workload
declaration. Provide NAT IPv4 egress or the `ecr.api`, `ecr.dkr`, and `logs`
interface endpoints and the S3 gateway endpoint. Confirm the task launches with
public IP assignment disabled, pulls its image, and publishes the reviewed result.
Changing task networking is an explicit deployment review for an existing target.
For the first release's genuinely empty database, inspection instead offers reviewed
initialization with all native SQL/parameters and control-table DDL. Type `Initialize
<deployment>` separately to launch it. The writer rechecks exact additive operations and
metadata-complete emptiness inside its transaction after acquiring canonical migration and
initialization locks. No existing objects/extra user schemas/large objects, markers or ledger
may be present; populated unknown or partial schemas are refused without adoption/reset.

Task submission is not database success. Studio records the exact task ARN/request token,
CloudWatch destination and confirmed outcome; unknown transport/output leaves writes
unconfirmed, and tasks can continue if Studio closes. Inspect that task and database ledger
before retrying. No cloud task, database write or cancellation happens automatically.
The task allows up to ten seconds for database locks and thirty seconds idle in a
transaction. Individual read statements have a sixty-second limit, and write
statements have a two-minute limit. A task that reaches twelve minutes exits and
requires outcome reconciliation through the recorded task and ledger. Plan longer
data backfills as separately reviewed work.

The reviewed operator needs `rds:DescribeDBInstances` in addition to the existing
task metadata, launch and log permissions. The `db-migrate` CloudWatch stream and
request identifier record the original task outcome. The task uses the direct writer
and logs in with IAM, so no
credential reaches your machine. The deployment creates the `app_user` login it uses, so on a
first installation deploy before migrating. `npm run task:cloud -- <task-id>` launches any
other cloud-enabled task the same way.

A failed migration or incompatible release needs its own recovery plan; redeploying an old
frontend does not undo data changes. Do not use direct schema synchronization as a substitute
for reviewing a production migration.

## Publish the client

The private workflow uses the app CLI and an authorized operator. The Studio source includes a static release service and component, but the current Deploy view does not mount its publication panel. Infrastructure apply and client publication each require their own target and approval.

1. Verify the operator identity, account, region, named production deployment and website stack. Run `npm run export:cdk-outputs -- --deployment <NAME> --profile <PROFILE> --region <REGION> --expected-mode prod`. Match the exported bucket, distribution and URL in `.framework/prod/outputs.json` to the stack's physical resources, expected bucket owner and CloudFront origin. Stop on a mismatch.
2. In an application build context without production credentials, run `npm --workspace client-app run build`. Vite uses the exported public settings. In a fresh directory stage the reviewed public regular files from `client-app/dist/`. Exclude environment files, source maps, symlinks and private inputs. Record the staged keys and digests and retain the last accepted assets.
3. With the scoped operator credentials, preview the two copies below. Set `PUBLIC_STAGE` to that directory and `S3_URI` to the approved website bucket and prefix. Confirm both key lists, destination, build identity and intended invalidation paths. Obtain publication approval for that release.

```sh
aws s3 cp "$PUBLIC_STAGE/" "$S3_URI" --recursive --exclude '*.html' --no-follow-symlinks --profile "$PROFILE" --region "$REGION" --dryrun
aws s3 cp "$PUBLIC_STAGE/" "$S3_URI" --recursive --exclude '*' --include '*.html' --no-follow-symlinks --profile "$PROFILE" --region "$REGION" --dryrun
```

4. Recheck the hashes. Run the reviewed copies in the same order with `--dryrun` removed. Check the uploaded bytes against the staged manifest before submitting the separately approved CloudFront invalidation. Wait for its completion and verify the deployed application below. This procedure preserves previous assets. If interrupted, inspect the published keys and HTML before retrying. A return to the previous client uses the retained assets and a new target-specific publication decision. [AWS CLI copy options](https://docs.aws.amazon.com/cli/latest/reference/s3/cp.html)

Ship coupled auth changes (cookies, PKCE, refresh rotation, /api behavior) with the matching frontend in one release window. On the first deployment obtain the public outputs before building. The browser uses same-origin `/api`. Verify the actual signed-in request, cross-user denial and deployed revision.

## Verify the release

- Test direct navigation to a nested frontend route and confirm /api errors remain API errors.
- Sign in, reload, exercise session refresh, and sign out. Test Google if configured.
- List/create/archive/delete a Project and reload to confirm persisted results. Test with two
  accounts when changing ownership behavior; one account must not mutate the other's records.
- Run db:verify for the selected database. Check relevant Lambda/container logs.
- For invocation changes, follow [task/workflow verification](FRAMEWORK.md#verifying-task-and-workflow-invocation)
  and record terminal results, not only submission acknowledgements.

Offline verify, CDK synth, and successful deployment each check different things. Report
which were actually performed; none alone proves browser or live database behavior.

## Routine updates and recovery

For an existing deployment, review changes, verify/build, synth/diff, apply the reviewed
release/migration order, deploy affected stacks, re-export changed outputs, publish changed
client assets, and smoke-test. Use `cdk list` to identify exact stack names. A single-stack
deploy may deploy dependencies; use --exclusively only after reviewing what must co-release.
The async/event stack keeps its historical AsynchronousLambdaFunctionsStack suffix.

| Failure | Investigation |
| --- | --- |
| Cognito custom-domain InvalidRequest | Inspect DNS and current domain/distribution ownership, certificate region/coverage, and CloudFormation events; remove only a confirmed conflicting old record |
| Hosted UI returns frontend HTML | The auth hostname points at the website distribution instead of Cognito's target |
| Google succeeded but callback fails | Check redirect URI, state/PKCE, emailVerified mapping, application tables, and callback logs |
| API Gateway 401 | Check ID-token audience/issuer/expiry and Authorization header |
| Auth endpoint 403 | Check trusted-origin settings and the same-origin /api route |
| Lambda 500 on first sign-in | Check RDS connectivity/credentials and whether reviewed migrations were applied |
| Local works but prod synth fails | Inspect prod-only resources/dependency edges and root esbuild resolution |

Do not delete a live Cognito stack as routine domain-error recovery. A failed fresh stack
may require CloudFormation cleanup, but first inspect its state, existing users, retention,
and dependent resources. Custom-domain CloudFront creation/deletion can take time.

## Teardown

Teardown is a separate deliberate action. Without effective database retention the database is
deleted with a final snapshot, and its automated backups are kept for their retention window.
First see what would be deleted, in which order, and what would remain:

```powershell
npm run destroy:resources -- --deployment <NAME> -c prodDeployment=true --profile <PROFILE> --region <REGION> --plan --save-plan .cache/delete-review.json
npm run destroy:resources -- --apply .cache/delete-review.json --profile <PROFILE> --confirm <NAME>
```

The stacks are the ones whose own records name the deployment, found in AWS rather than by
synthesizing the current source, so a renamed or removed stack is still deleted and no Docker
is needed. The mode must be stated and must match what is deployed; omit `-c prodDeployment=true`
for a development deployment. Importers are deleted before the stacks they import from.
Termination protection is switched off only when the saved review explicitly includes
that choice and the operator supplies the typed confirmation. Stacks named like
the deployment's but without its identity are left in place. A stack that fails to delete
stops the teardown and names the resources CloudFormation could not remove; `--retain-failed`
keeps those and deletes the rest. Managed secrets are kept (a returning deployment reuses them),
the deployment record is removed, and anything still tagged `framework:deployment=<NAME>`
afterwards is listed. Avoid custom
Cognito domains for disposable deployment tests when domain lifecycle is not under test.

Deletion reviews expire after 15 minutes and bind immutable deployed stack identities, account/region, dependencies and data policies. Required unreadable evidence or external importers block deletion. If termination protection must be disabled, explicitly include `--allow-disable-protection` while preparing a new review; `--retain-failed` likewise belongs on that reviewed preparation, with the exact failed resource IDs shown. Applying cannot widen those choices. Changed or partially deleted scope requires a fresh review. `<review>.result.json` records completed stack IDs and any failing phase; managed secrets and retained resources remain separately visible. Explicit identity teardown never needs current source or synth.

The review checks actual deployed retained-resource dependencies. A retained RDS
instance with deletable networking/credentials, or retained User Pool with a
deletable trigger function, blocks teardown until a separately reviewed update
protects or reconfigures those dependencies. Physical identities and resolved
relationships are saved durably under `.framework/retained-resources` before any
deletion, including partial outcomes. Preserve that evidence outside disposable
checkouts. Retained RDS/network resources keep their costs; reference-only shells
do not own or delete those external resources. Retention does not reconnect a new
deployment automatically. Use the explicit inspected source-reference workflow
in [Framework](FRAMEWORK.md#stateful-retention-and-explicit-reuse); import, restore,
SQL, user operations and permanent deletion remain separate actions.
