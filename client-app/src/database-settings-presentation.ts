import type { DatabaseSettings } from "aws-studio/config/database";

export type DatabaseSettingsGroup = "capacity" | "resilience" | "connections" | "maintenance";
export const databaseSettingFields: readonly {
  key: keyof DatabaseSettings;
  label: string;
  group: DatabaseSettingsGroup;
  type?: "number" | "boolean";
  /** Shown inside the input; the accessible name keeps it as "Label (unit)". */
  unit?: string;
  options?: readonly string[];
}[] = [
  { key: "instanceClass", label: "Instance class", group: "capacity" },
  { key: "storageType", label: "Storage type", options: ["gp2", "gp3", "io2"], group: "capacity" },
  {
    key: "allocatedStorage",
    label: "Allocated storage",
    unit: "GiB",
    type: "number",
    group: "capacity",
  },
  {
    key: "maxAllocatedStorage",
    label: "Storage autoscaling ceiling",
    unit: "GiB",
    type: "number",
    group: "capacity",
  },
  { key: "iops", label: "Provisioned IOPS", type: "number", group: "capacity" },
  {
    key: "throughput",
    label: "Storage throughput",
    unit: "MiB/s",
    type: "number",
    group: "capacity",
  },
  { key: "multiAz", label: "Multi-AZ standby", type: "boolean", group: "resilience" },
  { key: "readReplicaCount", label: "Read replicas", type: "number", group: "resilience" },
  { key: "readReplicaInstanceClass", label: "Replica instance class", group: "resilience" },
  { key: "readReplicaMultiAz", label: "Multi-AZ replicas", type: "boolean", group: "resilience" },
  {
    key: "backupRetentionDays",
    label: "Backup retention",
    unit: "days",
    type: "number",
    group: "resilience",
  },
  { key: "backupWindow", label: "Backup window (UTC)", group: "resilience" },
  {
    key: "proxyEnabled",
    label: "RDS Proxy with IAM authentication",
    type: "boolean",
    group: "connections",
  },
  {
    key: "proxyMaxConnectionsPercent",
    label: "Proxy connection limit",
    unit: "%",
    type: "number",
    group: "connections",
  },
  {
    key: "proxyBorrowTimeoutSeconds",
    label: "Proxy borrow timeout",
    unit: "seconds",
    type: "number",
    group: "connections",
  },
  {
    key: "proxyIdleClientTimeoutSeconds",
    label: "Proxy idle timeout",
    unit: "seconds",
    type: "number",
    group: "connections",
  },
  { key: "engineVersion", label: "PostgreSQL version", group: "maintenance" },
  {
    key: "autoMinorVersionUpgrade",
    label: "Automatic minor version upgrades",
    type: "boolean",
    group: "maintenance",
  },
  {
    key: "allowMajorVersionUpgrade",
    label: "Allow major version upgrade",
    type: "boolean",
    group: "maintenance",
  },
  {
    key: "applyImmediately",
    label: "Apply outside maintenance window",
    type: "boolean",
    group: "maintenance",
  },
  { key: "maintenanceWindow", label: "Maintenance window (UTC)", group: "maintenance" },
  {
    key: "logRetentionDays",
    label: "Log retention",
    unit: "days",
    type: "number",
    group: "maintenance",
  },
];
export const databaseSettingFieldName = (field: (typeof databaseSettingFields)[number]) =>
  field.unit ? `${field.label} (${field.unit})` : field.label;
export const databaseSettingOptions = [
  ...databaseSettingFields.map(field => ({ key: field.key, label: databaseSettingFieldName(field) })),
  { key: "logExports", label: "Log exports" } as const,
];
