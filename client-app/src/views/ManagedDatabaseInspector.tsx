import { Link } from "@tanstack/react-router";
import { inspectorHeaderClasses, inspectorNoteClasses, inspectorRelationListClasses } from "../inspector-ui";
import { EntityName } from "./EntityName";
import { buttonClasses } from "../ui/Button";
import { APPLICATION_DATABASE_TITLE, databaseConsumers, managedDatabaseTopology, type ManagedDatabaseTopology } from "../../shared/managed-database";
import { ownershipOf } from "../../shared/framework-management";
import { sourceEditBlocked } from "../editing-state";
import { displayName } from "../naming";
import { useStudio } from "../studio";
import { InspectorDisclosure, InspectorFact, InspectorFacts, InspectorKind, InspectorResourceRow } from "./InspectorUI";
import { EntityIcon } from "./EntityIcon";
import { Description } from "./Description";
import { Written } from "./Written";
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

/**
 * One application database, presented through its local and AWS implementations. It reads like
 * every other declaration inspector: identity and facts (where each environment runs it, its
 * schema, owning stack and source lines), Description, Tags, Ownership, Logs, Settings, then who
 * uses it and how to remove it.
 */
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
  const tables = snapshot.schema.tables.length;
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
          icon="database"
          reference={`${database.databaseName} · ${database.id}`}
        />
        <OwnershipStatus entity={declaration} />
        {/* Where each environment runs the database and what both share are header facts, on the
            same label column as its source lines, rather than a section of their own. */}
        <InspectorFacts data-slot="database-environments">
          <InspectorFact label="Development">
            <span className="min-w-0 wrap-anywhere" data-slot="database-environment">
              Local PostgreSQL
              {postgres ? (
                <>
                  {" · "}<code>{postgres.image}</code>
                  {postgres.temporary ? " · Temporary storage" : null}
                  {postgres.volumes.map((volume) => <span key={volume}> · volume <code>{volume}</code></span>)}
                </>
              ) : " · Not configured"}
            </span>
          </InspectorFact>
          <InspectorFact label="Production">
            <span className="min-w-0 wrap-anywhere" data-slot="database-environment">
              Amazon RDS{rds && !rds.absent ? "" : " · Not configured"}
            </span>
          </InspectorFact>
          <InspectorFact label="Schema">
            <Link to="/database" search={{}} className={buttonClasses({ variant: "link" })} data-slot="schema-link">
              {tables === 0 ? "No tables yet" : `${tables} ${tables === 1 ? "table" : "tables"}`}
            </Link>
          </InspectorFact>
          {nativeStack && topology.stack ? (
            <InspectorFact label="Stack">
              {/* Named the way a stack member names its stack. */}
              <button type="button" className={buttonClasses({ variant: "link" })} onClick={() => select(nativeStack)}>
                {displayName(model, topology.stack.id, topology.stack.stackClass ?? topology.stack.path.join("."))}
              </button>
            </InspectorFact>
          ) : null}
        </InspectorFacts>
        <Written placement="header" location={source} label="Declared in" />
        {postgres ? <Written placement="header" location={postgres.source} label="Compose" /> : null}
        {nativeStack ? (
          <Written placement="header" location={snapshot.source.entities[database.resource]?.key} label="Native resource" />
        ) : null}
        {compositionSource ? <Written placement="header" location={compositionSource} label="CDK composition" /> : null}
        <IssueNotice issues={deploymentReadinessIssues(productionIssues)} />
      </header>
      <Description entity={declaration} />
      <Tags entity={declaration} />
      <Ownership entity={declaration} />
      <ResourceLogs selected={mode === "dev" && postgres ? postgres.id : database.resource} />
      <ManagedDatabaseControls>
        <DatabasePlacement />
        <DataRetention kind="database" productionInspector />
      </ManagedDatabaseControls>
      {/* Workloads that declare `database: true`, in the shared resource-access row grammar. */}
      <InspectorDisclosure title="Access to this resource" count={consumers.length} data-slot="database-access">
        {consumers.length ? (
          <ul className={inspectorRelationListClasses} data-slot="database-consumers">
            {consumers.map((consumer) => {
              const target =
                model.targets.find((item) => item.ref === consumer.target) ??
                snapshot.models.prod.targets.find((item) => item.ref === consumer.target);
              return (
                <InspectorResourceRow
                  key={consumer.target}
                  data-slot="database-consumer"
                  icon={<EntityIcon size={26} icon={target?.kind ?? "lambda"} />}
                  title={
                    <button type="button" className={buttonClasses({ variant: "link" })} onClick={() => select(consumer.target)}>
                      {consumer.title}
                    </button>
                  }
                >
                  <span>
                    {consumer.connection === "direct" ? "Direct writer" : "Application writer"}
                    {consumer.readers ? " and readers" : ""} · {consumer.maxConnections}{" "}
                    {consumer.maxConnections === 1 ? "connection" : "connections"} per process
                  </span>
                </InspectorResourceRow>
              );
            })}
          </ul>
        ) : (
          <p className={inspectorNoteClasses}>No workloads connect to this database.</p>
        )}
      </InspectorDisclosure>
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
