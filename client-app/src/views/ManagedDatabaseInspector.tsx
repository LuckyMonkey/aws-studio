import { inspectorHeaderClasses, inspectorNoteClasses } from "../inspector-ui";
import { EntityName } from "./EntityName";
import { buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import { APPLICATION_DATABASE_TITLE, databaseConsumers, managedDatabaseTopology, type ManagedDatabaseTopology } from "../../shared/managed-database";
import { ownershipOf } from "../../shared/framework-management";
import { sourceEditBlocked } from "../editing-state";
import { useStudio } from "../studio";
import { InspectorDisclosure, InspectorKind, InspectorSection, InspectorSummary } from "./InspectorUI";
import { EntityIcon } from "./EntityIcon";
import { Description } from "./Description";
import { Written } from "./Written";
import { SchemaLink } from "./SchemaDetails";
import { ManagedDatabaseControls } from "./ManagedDatabaseControls";
import { DatabasePlacement } from "./DatabasePlacement";
import { Tags } from "./Tags";
import { DeploymentOwnership, useHoverEnvironments } from "./Deployment";
import { OwnershipStatus } from "./ResourceStatus";
import { Ownership } from "./Ownership";
import { ResourceLogs } from "./ResourceLogs";
import { ResourceRemoval } from "./ResourceRemoval";
import { DataRetention } from "./DataRetention";
import { deploymentReadinessIssues } from "../issues";
import { IssueNotice } from "./IssueNotice";

/** One application database, presented through its local and AWS implementations. */
export function ManagedDatabaseInspector({
  topology,
}: {
  readonly topology: ManagedDatabaseTopology;
}) {
  const { snapshot, model, select, mode, draft, draftState, live } = useStudio();
  const { declaration: database, id: declaration } = topology;
  const developmentTopology = managedDatabaseTopology(snapshot.models.dev);
  const productionTopology = managedDatabaseTopology(snapshot.models.prod);
  const postgres = developmentTopology?.id === declaration ? developmentTopology.local : undefined;
  const rds = productionTopology?.id === declaration ? productionTopology.writer : undefined;
  const nativeStack = database.provisioning !== "framework"
    ? topology.collapseStack ? topology.stackSelection : topology.stack?.id
    : undefined;
  const consumers = databaseConsumers(Object.values(snapshot.models), database.id);
  const productionIssues = snapshot.models.prod.readinessIssues?.filter(issue => issue.entity === declaration
    && (issue.code === "database-factory-missing" || issue.code === "database-factory-unverified"));
  const compositionSource = productionIssues?.find(issue => issue.source)?.source;
  const source = snapshot.source.entities[declaration]?.value;
  const ownership = ownershipOf(model, declaration);
  const environments = useHoverEnvironments("database", declaration);
  const pendingRemoval = draftState.entries.some(entry => entry.kind === "removeDatabase" && entry.database === database.id);
  return (
    <>
      <header className={inspectorHeaderClasses}>
        <InspectorKind
          environments={{
            ...environments,
            note: nativeStack ? "Local PostgreSQL follows Compose. Production RDS follows its owning stack." : undefined,
            details: nativeStack ? <DeploymentOwnership owners={[{ id: nativeStack, title: "database stack" }]} /> : undefined,
          }}
        >
          PostgreSQL database
        </InspectorKind>
        <EntityName
          entity={declaration}
          fallback={APPLICATION_DATABASE_TITLE}
          icon="postgres"
          reference={`${database.databaseName} · ${database.id}`}
        />
        <OwnershipStatus entity={declaration} />
        <Written placement="header" location={source} label="Declared in" />
        <IssueNotice issues={deploymentReadinessIssues(productionIssues)} />
        {compositionSource ? <Written placement="header" location={compositionSource} label="CDK composition" /> : null}
      </header>
      <Description entity={declaration} />
      <InspectorSection
        title="Environments"
        description="Independent data in development and production, with a shared schema."
        actions={<SchemaLink />}
      >
        <dl className="m-0 divide-y divide-rule text-caption" data-slot="database-environments">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-2 py-2 first:pt-0" data-slot="database-environment">
            <dt><strong className="font-medium">Development</strong></dt>
            <dd className="m-0 min-w-0 text-right text-graphite wrap-anywhere">
              Local PostgreSQL{postgres ? <> · <code>{postgres.image}</code></> : " · Not configured"}
            </dd>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-2 py-2 last:pb-0" data-slot="database-environment">
            <dt><strong className="font-medium">Production</strong></dt>
            <dd className="m-0 text-right text-graphite">
              Amazon RDS{rds && !rds.absent ? "" : " · Not configured"}
            </dd>
          </div>
        </dl>
        {postgres ? (
          <details className="mt-2 text-caption" data-slot="database-local-storage">
            <InspectorSummary className="cursor-pointer font-medium">Local storage</InspectorSummary>
            <div className="grid gap-1 pt-1">
              <Written location={postgres.source} label="Compose service" />
              {snapshot.descriptions.values[postgres.id] ? (
                <p className={inspectorNoteClasses}>{snapshot.descriptions.values[postgres.id]}</p>
              ) : null}
              {postgres.volumes.map((volume) => <code className="wrap-anywhere" key={volume}>{volume}</code>)}
            </div>
          </details>
        ) : null}
      </InspectorSection>
      <ManagedDatabaseControls>
        <DatabasePlacement />
        <DataRetention kind="database" productionInspector />
      </ManagedDatabaseControls>
      <InspectorDisclosure title="Connected workloads" count={consumers.length}>
        {consumers.length === 0 ? <p className={inspectorNoteClasses}>No database consumers declared.</p> : null}
        <ul className="m-0 list-none p-0" data-slot="database-consumers">
          {consumers.map((consumer) => {
            const target =
              model.targets.find((item) => item.ref === consumer.target) ??
              snapshot.models.prod.targets.find((item) => item.ref === consumer.target);
            return (
              <li
                className="flex items-start justify-between gap-3 border-t border-rule py-3 first:border-t-0 vp-420:flex-wrap inspector-420:flex-wrap"
                key={consumer.target}
              >
                <button
                  className={cx(
                    buttonClasses({ variant: "link" }),
                    "flex min-w-0 items-start gap-2 text-left",
                  )}
                  onClick={() => select(consumer.target)}
                >
                  <EntityIcon icon={target?.kind ?? "lambda"} size={22} />
                  <span className="grid min-w-0">
                    {consumer.title}
                    <code className="text-micro text-graphite wrap-anywhere">
                      {consumer.target}
                    </code>
                  </span>
                </button>
                <span className="flex-none text-right text-caption text-graphite vp-420:pl-7.5 vp-420:text-left inspector-420:pl-7.5 inspector-420:text-left">
                  {consumer.connection === "direct" ? "Direct writer" : "Application writer"}
                  {consumer.readers ? " + readers" : ""}
                  <br />
                  Pool: {consumer.maxConnections} / process
                </span>
              </li>
            );
          })}
        </ul>
      </InspectorDisclosure>
      <Tags entity={declaration} />
      <ResourceLogs selected={mode === "dev" && postgres ? postgres.id : database.resource} />
      {nativeStack ? (
        <InspectorDisclosure title="Infrastructure">
          <button
            type="button"
            className={buttonClasses({ variant: "quiet", size: "compact" })}
            onClick={() => select(nativeStack)}
          >
            Inspect database stack
          </button>
          <Written
            location={snapshot.source.entities[database.resource]?.key}
            label="Native resource"
          />
        </InspectorDisclosure>
      ) : null}
      {ownership.managedBy !== "developer" ? <Ownership entity={declaration} title="Database declaration ownership" /> : null}
      {database.provisioning === "framework" && ownership.managedBy === "developer" ? (
        <ResourceRemoval
          description="Apply removes the database declaration. Production storage has a separate lifecycle."
          disabled={sourceEditBlocked({ draftState, draft, model, live }) || draft.dirty}
          status={pendingRemoval ? "modified" : undefined}
          onReview={() => {
            draft.removeDatabase(database.id);
            void draft.review();
          }}
        />
      ) : null}
    </>
  );
}
