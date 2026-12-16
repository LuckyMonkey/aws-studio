import { markInfrastructure } from "./framework-inventory";
import { linkResource, linkResources } from "./framework-resources";
import { frameworkVpc, referenceFrameworkNetwork, retainFrameworkNetwork } from "./framework-network";
import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as rds from "aws-cdk-lib/aws-rds";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import * as sns from "aws-cdk-lib/aws-sns";
import { DATABASE_LOGIN, DATABASE_RUNTIME_LOGIN, type CdkResourceGroup, type CloudMode, type DatabaseMonitoringPolicy, type FrameworkDatabase } from "aws-studio/config";
import { bindDatabaseConnectionTarget, bindPostgresDatabase, type DatabaseEndpoint } from "./framework-database";
import { resolveDatabaseSettings, type DatabaseSettings } from "./database-settings";
import type { resolveDeploymentInputs } from "./deployment";
import { assertDatabaseReference, type DatabaseReference } from "aws-studio/deploy/stateful-references";

export interface RdsStackProps extends cdk.StackProps {
  /** Source settings without moving the established RdsStack/native scopes. */
  readonly definition: FrameworkDatabase;
  /** Optional catalog entry for callers keeping their native stack declaration. */
  readonly catalog?: CdkResourceGroup<RdsStack>;
  primaryDatabaseName?: string;
  databaseSettings?: DatabaseSettings;
  retainStatefulResources?: boolean;
  deletionProtection?: boolean;
  /** Reference an explicitly inspected retained instance without adopting its ownership. */
  reference?: DatabaseReference;
  /** Days of automated backups. Defaults to 7; 0 turns them off. */
  backupRetentionDays?: number;
}

export class RdsStack extends cdk.Stack {
  /**
   * The application's database: framework.config.ts names it as `database`,
   * and a workload reaches it by declaring `database: true`.
   */
  public readonly database: rds.IDatabaseInstance;

  constructor(scope: Construct, id: string, props: RdsStackProps) {
    super(scope, id, props);

    const { definition } = props;
    const primaryDatabaseName = props.primaryDatabaseName ?? definition.databaseName;
    const retainStatefulResources = props.retainStatefulResources ?? false;
    const settings = props.databaseSettings ?? resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: definition.settings });
    if (definition.rolePolicy === "split-v1" && Number(settings.engineVersion.split(".")[0]) < 16) throw new Error("The split-v1 database role policy requires PostgreSQL 16 or later.");
    if (props.reference) {
      const reference = props.reference;
      if (definition.rolePolicy === "split-v1") throw new Error("The split-v1 database role policy requires managed SQL bootstrap. Retained database references currently use the existing app_user.");
      if (definition.monitoring) throw new Error("Configure monitoring with the retained database's owner. Reference mode does not manage its alarms.");
      assertDatabaseReference(reference, { account: this.account, region: this.region });
      if (primaryDatabaseName !== reference.databaseName) throw new Error("Retained database name differs from the application declaration; review the expected database before reconnecting.");
      if (settings.proxyEnabled || settings.readReplicaCount > 0) throw new Error("Retained database reference currently uses its direct writer only. Disable Proxy/read replicas in the selected source or deployment inputs before review; existing instances are not modified or adopted.");
      if (settings.engineVersion.split(".")[0] !== reference.engineVersion.split(".")[0]) throw new Error("Retained PostgreSQL major version differs from the application's reviewed engine setting.");
      referenceFrameworkNetwork(this, definition.vpc, reference.network);
      const vpc = frameworkVpc(this, definition.vpc);
      const securityGroups = reference.securityGroupIds.map((group, index) => ec2.SecurityGroup.fromSecurityGroupId(this, `ReferencedDatabaseSecurityGroup${index + 1}`, group, { mutable: true }));
      this.database = rds.DatabaseInstance.fromDatabaseInstanceAttributes(this, "ReferencedPostgresDatabase", {
        instanceIdentifier: reference.instanceIdentifier, instanceResourceId: reference.instanceResourceId,
        instanceEndpointAddress: reference.endpoint, port: reference.port, securityGroups,
        engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.of(reference.engineVersion, reference.engineVersion.split(".")[0]!) }),
      });
      const endpoint: DatabaseEndpoint = {
        hostname: reference.endpoint, port: reference.port, connections: this.database.connections, vpc, kind: "direct",
        grantConnect: (grantee, login) => this.database.grantConnect(grantee, login),
      };
      bindDatabaseConnectionTarget(this, definition.resource, {
        directWriter: endpoint, applicationWriter: endpoint, readers: [], databaseName: reference.databaseName, login: DATABASE_LOGIN,
        writerResourceId: reference.instanceResourceId,
        bootstrap: () => { /* Existing app_user is a prerequisite; no SQL or secret read. */ },
      });
      // Imported constructs emit no CloudFormation resource. Keep even an
      // unused reference stack deployable without changing the external DB.
      new ssm.StringParameter(this, "ReferencedDatabaseIdentity", {
        description: "Externally managed PostgreSQL reference identity; no credentials",
        stringValue: JSON.stringify({ version: 1, instanceIdentifier: reference.instanceIdentifier, instanceResourceId: reference.instanceResourceId, sourceStackId: reference.sourceStackId }),
      });
      this.node.addMetadata("framework:database-reference:v1", reference);
      this.linkDatabase(definition, props.catalog);
      this.publishDatabaseOutputs();
      return;
    }
    const backupRetentionDays = props.backupRetentionDays ?? settings.backupRetentionDays;
    if (settings.readReplicaCount > 0 && backupRetentionDays === 0) throw new Error("Read replicas require positive backup retention on the writer.");
    const vpc = frameworkVpc(this, definition.vpc);
    if (retainStatefulResources) {
      retainFrameworkNetwork(this, definition.vpc);
      cdk.Aspects.of(this).add({ visit(node) {
        if (cdk.CfnResource.isCfnResource(node) && ["AWS::EC2::SecurityGroup", "AWS::EC2::SecurityGroupIngress", "AWS::RDS::DBSubnetGroup", "AWS::RDS::DBParameterGroup", "AWS::SecretsManager::Secret", "AWS::SecretsManager::SecretTargetAttachment", "AWS::KMS::Key"].includes(node.cfnResourceType)) node.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
      } });
    }
    const vpcSubnets = { subnetType: definition.subnet === "private" ? ec2.SubnetType.PRIVATE_WITH_EGRESS : ec2.SubnetType.PRIVATE_ISOLATED };
    const storageType = { gp2: rds.StorageType.GP2, gp3: rds.StorageType.GP3, io2: rds.StorageType.IO2 }[settings.storageType];

    // The declaration selects private or isolated subnets. The database has no
    // public address and admits nobody until a workload declares
    // database: true. Workloads log in as the IAM login the framework creates
    // on deploy, never with a password. The master user is RDS's requirement:
    // its generated password is read once, on deploy, to create that login.
    const database = this.database = new rds.DatabaseInstance(this, "PostgresDatabase", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.of(settings.engineVersion, settings.engineVersion.split(".")[0]!),
      }),
      instanceType: new ec2.InstanceType(settings.instanceClass.slice(3)),
      vpc,
      vpcSubnets,
      publiclyAccessible: false,
      // Encryption at rest with the AWS-managed key costs nothing.
      storageEncrypted: true,
      credentials: rds.Credentials.fromGeneratedSecret("postgres"),
      iamAuthentication: true,
      databaseName: primaryDatabaseName,
      allocatedStorage: settings.allocatedStorage,
      ...(settings.maxAllocatedStorage === 0 ? {} : { maxAllocatedStorage: settings.maxAllocatedStorage }),
      storageType, iops: settings.iops, storageThroughput: settings.throughput,
      multiAz: settings.multiAz,
      allowMajorVersionUpgrade: settings.allowMajorVersionUpgrade,
      autoMinorVersionUpgrade: settings.autoMinorVersionUpgrade,
      ...(settings.applyImmediately === undefined ? {} : { applyImmediately: settings.applyImmediately }),
      preferredBackupWindow: settings.backupWindow,
      preferredMaintenanceWindow: settings.maintenanceWindow,
      cloudwatchLogsExports: [...settings.logExports],
      cloudwatchLogsRetention: settings.logRetentionDays,
      backupRetention: cdk.Duration.days(backupRetentionDays),
      // Kept after the instance is gone, so a mistaken deletion is recoverable
      // for the retention window.
      deleteAutomatedBackups: false,
      deletionProtection: props.deletionProtection ?? retainStatefulResources,
      // Unretained, deleting the database (by `cdk destroy` or a replacement)
      // still leaves a final snapshot behind.
      removalPolicy: retainStatefulResources
        ? cdk.RemovalPolicy.RETAIN
        : cdk.RemovalPolicy.SNAPSHOT,
    });
    // The secret has no snapshot to take, so it keeps the plain pair.
    database.secret?.applyRemovalPolicy(
      retainStatefulResources ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
    );

    const readReplicas = Array.from({ length: settings.readReplicaCount }, (_, index) => new rds.DatabaseInstanceReadReplica(this, `ReadReplica${index + 1}`, {
      sourceDatabaseInstance: database,
      instanceType: new ec2.InstanceType(settings.readReplicaInstanceClass.slice(3)),
      vpc, vpcSubnets,
      // CloudFormation requires encryption to be inherited from the source writer.
      publiclyAccessible: false, iamAuthentication: true,
      // Inherit the writer's actual allocation, including prior storage autoscaling.
      ...(settings.maxAllocatedStorage === 0 ? {} : { maxAllocatedStorage: settings.maxAllocatedStorage }),
      storageType, iops: settings.iops, storageThroughput: settings.throughput,
      multiAz: settings.readReplicaMultiAz,
      autoMinorVersionUpgrade: settings.autoMinorVersionUpgrade,
      ...(settings.applyImmediately === undefined ? {} : { applyImmediately: settings.applyImmediately }),
      preferredMaintenanceWindow: settings.maintenanceWindow,
      cloudwatchLogsExports: [...settings.logExports], cloudwatchLogsRetention: settings.logRetentionDays,
      deletionProtection: retainStatefulResources,
      removalPolicy: retainStatefulResources ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
    }));
    let proxy: rds.DatabaseProxy | undefined;
    if (settings.proxyEnabled) {
      const role = new iam.Role(this, "DatabaseProxyRole", { assumedBy: new iam.ServicePrincipal("rds.amazonaws.com") });
      database.grantConnect(role, definition.rolePolicy === "split-v1" ? DATABASE_RUNTIME_LOGIN : DATABASE_LOGIN);
      proxy = new rds.DatabaseProxy(this, "DatabaseProxy", {
        proxyTarget: rds.ProxyTarget.fromInstance(database), vpc,
        vpcSubnets,
        role, defaultAuthScheme: rds.DefaultAuthScheme.IAM_AUTH, requireTLS: true,
        maxConnectionsPercent: settings.proxyMaxConnectionsPercent,
        borrowTimeout: cdk.Duration.seconds(settings.proxyBorrowTimeoutSeconds),
        idleClientTimeout: cdk.Duration.seconds(settings.proxyIdleClientTimeoutSeconds),
      });
      database.connections.allowDefaultPortFrom(proxy, "RDS Proxy writer connections");
    }
    if (definition.monitoring) this.addDatabaseAlarms(definition.monitoring, settings, database, readReplicas);
    bindPostgresDatabase(this, definition.resource, { instance: database, proxy, readReplicas });

    this.linkDatabase(definition, props.catalog);

    this.publishDatabaseOutputs();
  }

  private addDatabaseAlarms(policy: DatabaseMonitoringPolicy, settings: DatabaseSettings, writer: rds.DatabaseInstance, readers: readonly rds.DatabaseInstanceReadReplica[]): void {
    const topic = cdk.Arn.split(policy.alarmTopicArn, cdk.ArnFormat.NO_RESOURCE_NAME);
    if (topic.account !== this.account || topic.region !== this.region || !cdk.Token.isUnresolved(this.partition) && topic.partition !== this.partition) {
      throw new Error("Database alarms require a standard SNS topic in the selected deployment account and region.");
    }
    const destination = new SnsAction(sns.Topic.fromTopicArn(this, "DatabaseAlarmTopic", policy.alarmTopicArn));
    const addAlarm = (id: string, instance: rds.DatabaseInstance | rds.DatabaseInstanceReadReplica, metric: string, threshold: number, low = false) => {
      const alarm = new cloudwatch.Alarm(this, id, {
        metric: instance.metric(metric, { period: cdk.Duration.minutes(1), statistic: low ? "Minimum" : "Maximum" }),
        threshold,
        comparisonOperator: low ? cloudwatch.ComparisonOperator.LESS_THAN_OR_EQUAL_TO_THRESHOLD : cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 3,
        datapointsToAlarm: 2,
        treatMissingData: cloudwatch.TreatMissingData.MISSING,
      });
      alarm.addAlarmAction(destination);
    };
    addAlarm("WriterCpu", writer, "CPUUtilization", 80);
    addAlarm("WriterLowStorage", writer, "FreeStorageSpace", (policy.lowStorageGiB ?? Math.ceil(settings.allocatedStorage * 0.1)) * 1024 ** 3, true);
    if (policy.lowMemoryMiB !== undefined) addAlarm("WriterLowMemory", writer, "FreeableMemory", policy.lowMemoryMiB * 1024 ** 2, true);
    if (policy.maxConnections !== undefined) addAlarm("WriterConnections", writer, "DatabaseConnections", policy.maxConnections);
    const lagThreshold = policy.replicaLagSeconds;
    if (lagThreshold !== undefined) {
      readers.forEach((reader, index) => addAlarm(`ReadReplica${index + 1}Lag`, reader, "ReplicaLag", lagThreshold));
    }
  }

  private linkDatabase(definition: FrameworkDatabase, catalog?: CdkResourceGroup<RdsStack>): void {
    if (catalog) {
      linkResources(this, catalog);
      return;
    }
    markInfrastructure(this, `resource:${definition.resource.path.slice(0, -1).join(".")}`);
    linkResource(this, definition.resource, this.database);
  }

  /** One owning-class declaration serves both native and reference stacks and
   * keeps Studio's static output inventory unique and visible. */
  private publishDatabaseOutputs(): void {
    new cdk.CfnOutput(this, "RdsDatabaseEndpoint", {
      value: this.database.instanceEndpoint.hostname,
      exportName: `${this.stackName}:RdsDatabaseEndpoint`,
    });
  }
}

type DatabaseDeployment = Pick<ReturnType<typeof resolveDeploymentInputs>,
  "databaseRetention" | "databaseBackupRetentionDays" | "database" | "stateful">;

export interface FrameworkDatabaseStackProps {
  readonly env: cdk.Environment;
  readonly stackId: (role: string) => string;
  readonly mode: CloudMode;
  readonly database?: FrameworkDatabase;
  readonly deployment: DatabaseDeployment;
}

/** Provision a declared database beside the application's other stacks. */
export function createFrameworkDatabase(scope: Construct, props: FrameworkDatabaseStackProps): RdsStack | undefined {
  const { database, deployment } = props;
  if (props.mode !== "prod" || database?.provisioning !== "framework") return;

  const reference = deployment.stateful.database.reference;
  const stack = new RdsStack(scope, props.stackId("RdsStack"), {
    env: props.env,
    definition: database,
    retainStatefulResources: deployment.databaseRetention,
    deletionProtection: deployment.stateful.database.deletionProtection,
    reference,
    backupRetentionDays: deployment.databaseBackupRetentionDays,
    databaseSettings: deployment.database,
  });
  if (reference) {
    const { natGateway, egressOnlyInternetGateway, gatewayEndpoints, interfaceEndpoints } = database.vpc;
    stack.templateOptions.metadata = {
      ...stack.templateOptions.metadata,
      "framework:stateful-reference": {
        kind: "database", reference,
        networkPolicy: { natGateway, egressOnlyInternetGateway, gatewayEndpoints, interfaceEndpoints },
      },
    };
  }
  return stack;
}
