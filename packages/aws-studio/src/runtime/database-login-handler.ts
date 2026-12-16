/**
 * Creates the database's IAM logins as a custom resource.
 *
 * RDS creates every instance with a master user and a password, and nothing can
 * log in with IAM until a role holding `rds_iam` exists. So on deploy this
 * handler connects as the master, the one time anything reads that password,
 * and configures the legacy login or the managed split-v1 role policy. Delete
 * leaves credentials intact for a retained database.
 */
import { rootCertificates } from "node:tls";
import pg from "pg";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { RDS_CA_BUNDLE } from "./rds-ca-bundle";
import { DATABASE_EMPTY_SQL } from "../../database/empty-database";

interface LoginProperties {
  readonly SecretArn: string;
  readonly Host: string;
  readonly Port: string;
  readonly Database: string;
  readonly Login: string;
  readonly RolePolicy?: "split-v1";
  readonly RuntimeLogin?: string;
}

interface LoginEvent {
  readonly RequestType: "Create" | "Update" | "Delete";
  readonly PhysicalResourceId?: string;
  readonly ResourceProperties: LoginProperties;
}

const SPLIT_ROLE_MARKER = "AWS Studio managed role policy split-v1";

type BootstrapClient = Pick<pg.Client, "query" | "escapeIdentifier" | "escapeLiteral">;

/** Provision fresh split roles in one transaction. Established writers require a reviewed adoption. */
export async function configureDatabaseLogins(client: BootstrapClient, { Database, Login, RolePolicy, RuntimeLogin }: LoginProperties): Promise<void> {
  const migrator = client.escapeIdentifier(Login);
  const database = client.escapeIdentifier(Database);
  if (RolePolicy === undefined) {
    await client.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${client.escapeLiteral(Login)}) THEN CREATE ROLE ${migrator} LOGIN; END IF; END $$`);
    await client.query(`GRANT rds_iam TO ${migrator}`);
    await client.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO ${migrator}`);
    await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${migrator}`);
    return;
  }
  if (RolePolicy !== "split-v1" || !RuntimeLogin || RuntimeLogin === Login) throw new Error("Invalid managed PostgreSQL role policy.");
  const runtime = client.escapeIdentifier(RuntimeLogin);
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout TO '5s'");
    await client.query("SET LOCAL statement_timeout TO '10s'");
    await client.query("SELECT pg_advisory_xact_lock(4590, 1)");
    const version = await client.query<{ major: number }>("SELECT current_setting('server_version_num')::int / 10000 AS major");
    if ((version.rows[0]?.major ?? 0) < 16) throw new Error("PostgreSQL role policy split-v1 requires PostgreSQL 16 or newer.");
    const roles = await client.query<{ rolname: string; marker: string | null }>("SELECT rolname, pg_catalog.shobj_description(oid, 'pg_authid') AS marker FROM pg_catalog.pg_roles WHERE rolname = ANY($1)", [[Login, RuntimeLogin]]);
    if (roles.rows.some(role => role.rolname === Login) && roles.rows.some(role => role.rolname === RuntimeLogin && role.marker === SPLIT_ROLE_MARKER)) {
      await client.query("COMMIT");
      return;
    }
    if (roles.rows.length || (await client.query(DATABASE_EMPTY_SQL)).rows[0]?.occupied !== false) {
      throw new Error("PostgreSQL role policy split-v1 requires a fresh writer. Existing databases need a separately reviewed role adoption.");
    }

    await client.query(`CREATE ROLE ${migrator} LOGIN`);
    await client.query(`CREATE ROLE ${runtime} LOGIN`);
    await client.query(`GRANT rds_iam TO ${migrator}, ${runtime}`);
    await client.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${database} FROM PUBLIC`);
    await client.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    await client.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${database} TO ${migrator}`);
    await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${migrator}`);
    await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${runtime}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${runtime}`);
    // PostgreSQL 16 role creators can administer new roles. Explicit SET
    // membership lets the RDS master configure grants under the actual object owner.
    await client.query(`GRANT ${migrator} TO CURRENT_USER WITH SET TRUE`);
    await client.query(`SET LOCAL ROLE ${migrator}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${runtime}`);
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO ${runtime}`);
    await client.query("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC");
    await client.query("RESET ROLE");
    await client.query(`REVOKE ${migrator} FROM CURRENT_USER`);
    await client.query(`COMMENT ON ROLE ${runtime} IS ${client.escapeLiteral(SPLIT_ROLE_MARKER)}`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

export async function handler(event: LoginEvent): Promise<{ PhysicalResourceId: string }> {
  const { SecretArn, Host, Port, Database, Login } = event.ResourceProperties;
  const physicalResourceId = `${Login}@${Database}`;
  if (event.RequestType === "Delete") return { PhysicalResourceId: event.PhysicalResourceId ?? physicalResourceId };

  const secret = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: SecretArn }));
  const master = JSON.parse(secret.SecretString ?? "{}") as { username?: string; password?: string };
  if (!master.username || !master.password) {
    throw new Error("The database's master secret has no username or password.");
  }
  const client = new pg.Client({
    host: Host,
    port: Number(Port),
    database: Database,
    user: master.username,
    password: master.password,
    ssl: { ca: [RDS_CA_BUNDLE, ...rootCertificates].join("\n"), rejectUnauthorized: true },
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  try {
    await configureDatabaseLogins(client, event.ResourceProperties);
  } finally {
    await client.end();
  }
  console.log(`The IAM database role policy is ready on ${Database}.`);
  return { PhysicalResourceId: physicalResourceId };
}
