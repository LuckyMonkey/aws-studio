# VPC and managed PostgreSQL declarations

The source contract separates friendly names, declaration IDs, and deployed construct
identities. Studio writes reviewed declarations; applying source never deploys or connects
to a database.

Before, the composition root paired a native database with its VPC, while infrastructure
settings lived in deployment inputs:

```ts
networks: [applicationVpc],
database: { resource: stacks.rds.database, vpc: applicationVpc },
```

For an application using the framework factory, one independently importable database
declaration owns its placement and defaults.

```ts
// framework-config/databases/application.ts
export const applicationDatabase = defineDatabase({
  id: "application",
  vpc: applicationVpc,
  subnet: "isolated",
  engine: "postgres",
  databaseName: "app_db",
  settings: {
    engineVersion: "16", instanceClass: "db.t3.micro",
    storageType: "gp2", allocatedStorage: 20, maxAllocatedStorage: 100,
    backupRetentionDays: 7, multiAz: false, readReplicaCount: 0, proxyEnabled: false,
  },
});

// framework.config.ts
networks: [applicationVpc, analyticsVpc],
database: applicationDatabase,
```

Workloads keep `database: true` and an explicit reference to the database's VPC. IAM-only
login, the local Compose PostgreSQL counterpart, and cross-VPC refusal remain unchanged.
Existing `DATABASE_*` inputs and matching CDK context override declaration defaults.
The CDK composition calls `createFrameworkDatabase` before its workload factories.
An explicit `resource` keeps a developer-owned native stack with its own
`linkResource` or `linkResources` call.

The ID belongs to the declaration rather than a singleton filename. Replica count, writer
and replica Multi-AZ, Proxy, storage, engine and maintenance policy are optional settings
on the same value. A future named database registry can compose these values and add
explicit named consumer references while preserving today's primary `database: true`.
Additional managed databases and separate local schemas are not provisioned by this change.

In Studio, **Add to application → VPC** scaffolds
`framework-config/networks/<id>.ts` and registers its import. Stable IDs and construct
identities must be unique. Display names are editable without renaming infrastructure.
Smart CIDR suggestions use unused private `/16`s; live validation rejects accidental
overlap before review. The DSL still permits deliberately overlapping independent VPCs.
The VPC Inspector reviews settings and removal. Removal requires no workload, database,
or native source references and removes the module, registry import and descriptions;
undo restores exact source. Referenced or custom modules receive a corrective refusal.

The map shows one **Application database** node for the declaration. It opens the
inspector in either mode, as does **Database → Configure PostgreSQL**. Existing map
links for the RDS stack, RDS writer and local PostgreSQL open the same inspector.
Its header facts name Compose PostgreSQL (image and volume) for Development and Amazon RDS
for Production. **Schema** links to their shared schema, and source lines locate the
declaration and its Compose service. Data is independent in each environment.
**Settings** holds the production RDS groups: placement, retention and recovery,
capacity, availability, Proxy and maintenance. **Proxy and connections** shows declared
application writer, direct migration and opt-in reader paths. **Access to this resource**
lists declared consumers and per-process pool limits. For native RDS stacks, the header's
**Stack** fact opens the stack and its CloudFormation outputs. Configured deployment
overrides identify their file and variable.

Edit literal settings in the inspector's **Settings**. Choose a production target to see
saved settings resolved by the installed framework. Studio shows the winning source
and any public resolved value alongside the editable inline fallback. Values read
from private inputs stay in their source file. The setting connection carries the
same target preview. Deploy review shows infrastructure changes for the selected
target and any command-line context. Live observations come from Deploy.

Use **Create and map input** beside an RDS setting to review the public parameter,
its catalog registration, and the RDS mapping together. **Database parameters** also
lists public inputs and lets you map an existing input. **Add parameter** opens the
shared input creator for a standalone source value in `inputs.database`.
Enable **Link to .env file** in the creator or input inspector to use a development
and production file value with an optional source default. Each mapped input shows
its RDS setting and links to its source inspector. Linked inputs and configured
legacy overrides link directly to their rows when the target uses `cdk-app/.env.prod`.
**Deployment overrides** remains available when the file has no configured RDS
entries. For the conventional file, choose a setting to open its `DATABASE_*` row.
Deployment review validates the named
target with its selected input file and CDK context. A named target with a custom
repository file is previewed using that file and edited in the developer's editor.
Studio reports when the installed framework lacks settings inspection support.
In supported framework releases, **Deletion protection** opens its own source
review. The final snapshot or retained-writer policy stays independently recorded.

For framework-provisioned RDS, **Input mappings** offers existing public inputs
available in production. Removing a mapping restores the setting's literal
fallback. The database declaration records the catalog reference.

```ts
settings: { instanceClass: "db.t3.micro" },
settingsInputs: { instanceClass: inputs.database.instanceClass },
```

Synthesis resolves explicit CDK context and legacy `DATABASE_*` overrides
first, then the mapped public input, then the literal setting and framework
default. A blank or missing optional mapping falls through. A required input without
a value fails in production. An invalid winning source
blocks review and synthesis with a setting and source diagnostic. Studio shows
source names without exposing values read from private deployment inputs.
Secret references and outputs produced by a deployed
stack are outside this setting contract. A project that supplies its own native
RDS stack can author the same reference in source when its CDK adapter forwards
`definition.settingsInputs` as `databaseSettingInputs` to `resolveDeploymentInputs`.

**Production RDS → Placement** offers registered VPCs and private or isolated subnets.
A VPC change stages one typed `databasePlacement`
operation, which updates the literal database declaration and every normalized framework
database consumer across both mode graphs. Consumer subnet tiers, database bindings,
construct IDs and native stack source stay intact. Computed/ambiguous declarations and
competing consumer placement edits receive a corrective refusal. Both mode evaluations
and TypeScript checks must pass before source review. Apply verifies the actual database
and consumer placement. A mismatch triggers guarded rollback of operation-owned writes. Use Git for intentional changes to saved source and Studio’s source recovery journal for an interrupted save.
Identity, database name and engine family remain source-owned.

For deployed RDS, source placement is preparation for a planned migration/cutover. It
does not copy data, guarantee an in-place AWS move, or authorize deployment. Review native
CDK wiring, both synths and the deployment change set separately. The database's current
VPC remains required until the declaration and consumers are reassigned; native source
references can still block removing the old VPC. No database is silently detached.

This is a source-configuration migration only. `RdsStack`, `PostgresDatabase`, subnet
group, secret attachment, replicas, Proxy, IAM-login bootstrap and endpoint output scopes
stay where they are. Complete before/after RDS templates are compared, including default
and Multi-AZ/replica/Proxy configurations. No schema or data migration is required by
the refactor; changing those policies later still requires separate synth/deployment review.

Region belongs to the named application deployment in `cdk-app/cdk.json`, not a VPC.
Its pinned account/region supplies every stack environment, AZ selection and regional
endpoint. Network construction rejects incompatible caller environments, including first
native use and later cached use. Existing target pins provide the guardrail; adding a
second allowed-regions vocabulary would duplicate it. Separate named targets can use
different regions, but do not imply replication or failover. Native same-VPC consumers
and ordinary CloudFormation cross-stack imports require the same account and region;
see [CDK environments](https://docs.aws.amazon.com/cdk/v2/guide/environments.html) and
[CloudFormation ImportValue restrictions](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/intrinsic-function-reference-importvalue.html).

Studio checks its browser/server protocol before edits. After server-side declaration API
changes, restart `npm run studio` and reload. Synchronous and asynchronous validation
errors both return JSON with corrective messages instead of HTML status pages.
