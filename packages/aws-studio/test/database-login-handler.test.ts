import assert from "node:assert/strict";
import test from "node:test";
import { escapeIdentifier, escapeLiteral } from "pg";
import { DATABASE_EMPTY_SQL } from "../database/empty-database";
import { configureDatabaseLogins } from "../src/runtime/database-login-handler";

const props = { SecretArn: "fixture", Host: "fixture", Port: "5432", Database: "app_db", Login: "app_user" };
const split = { ...props, RolePolicy: "split-v1", RuntimeLogin: "app_runtime" } as const;

function fixture(options: { major?: number; existing?: readonly { rolname: string; marker: string | null }[]; occupied?: boolean; failGrant?: boolean } = {}) {
  const statements: string[] = [];
  const client = {
    escapeIdentifier,
    escapeLiteral,
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes("server_version_num")) return { rows: [{ major: options.major ?? 16 }] };
      if (sql.includes("shobj_description")) return { rows: options.existing ?? [] };
      if (sql === DATABASE_EMPTY_SQL) return { rows: [{ occupied: options.occupied ?? false }] };
      if (options.failGrant && sql.includes("ALTER DEFAULT PRIVILEGES")) throw new Error("fixture grant failure");
      return { rows: [] };
    },
  } as Parameters<typeof configureDatabaseLogins>[0];
  return { client, statements };
}

test("legacy PostgreSQL bootstrap preserves its existing shared role grants", async () => {
  const { client, statements } = fixture();
  await configureDatabaseLogins(client, props);
  assert.deepEqual(statements, [
    `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN CREATE ROLE "app_user" LOGIN; END IF; END $$`,
    'GRANT rds_iam TO "app_user"',
    'GRANT CONNECT, CREATE ON DATABASE "app_db" TO "app_user"',
    'GRANT USAGE, CREATE ON SCHEMA public TO "app_user"',
  ]);
});

test("fresh split roles separate runtime privileges and leave the Prisma ledger under the migrator", async () => {
  const { client, statements } = fixture();
  await configureDatabaseLogins(client, split);
  assert.equal(statements[0], "BEGIN");
  assert.ok(statements.indexOf("SELECT pg_advisory_xact_lock(4590, 1)") < statements.indexOf(DATABASE_EMPTY_SQL));
  assert.ok(statements.indexOf(DATABASE_EMPTY_SQL) < statements.indexOf('CREATE ROLE "app_user" LOGIN'));
  assert.ok(statements.includes('GRANT rds_iam TO "app_user", "app_runtime"'));
  assert.ok(statements.includes('REVOKE CONNECT, TEMPORARY ON DATABASE "app_db" FROM PUBLIC'));
  assert.ok(statements.includes('SET LOCAL ROLE "app_user"'));
  assert.deepEqual(statements.filter(sql => / TO "app_runtime"$/.test(sql)), [
    'GRANT CONNECT ON DATABASE "app_db" TO "app_runtime"',
    'GRANT USAGE ON SCHEMA public TO "app_runtime"',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "app_runtime"',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO "app_runtime"',
  ]);
  assert.ok(statements.includes("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC"));
  assert.equal(statements.at(-1), "COMMIT");
});

test("split role bootstrap refuses legacy, nonempty and unsupported writers without role changes", async () => {
  for (const options of [{ existing: [{ rolname: "app_user", marker: null }] }, { occupied: true }, { major: 15 }]) {
    const { client, statements } = fixture(options);
    await assert.rejects(configureDatabaseLogins(client, split), /fresh writer|requires PostgreSQL 16/);
    assert.ok(statements.every(sql => !/^(CREATE ROLE|ALTER DEFAULT PRIVILEGES|GRANT )/.test(sql)));
    assert.equal(statements.at(-1), "ROLLBACK");
  }
});

test("a completed split role policy is retryable and a partial failure rolls back", async () => {
  const applied = fixture({ existing: [{ rolname: "app_user", marker: null }, { rolname: "app_runtime", marker: "AWS Studio managed role policy split-v1" }] });
  await configureDatabaseLogins(applied.client, split);
  assert.ok(!applied.statements.some(sql => sql.startsWith("CREATE ROLE")));
  assert.equal(applied.statements.at(-1), "COMMIT");
  const failure = fixture({ failGrant: true });
  await assert.rejects(configureDatabaseLogins(failure.client, split), /fixture grant failure/);
  assert.equal(failure.statements.at(-1), "ROLLBACK");
  assert.ok(!failure.statements.some(sql => sql.startsWith("COMMENT ON ROLE")));
});
