import type { ModelResource, ModelRoute, ModelTarget } from "../shared/model";
import { basePath } from "./plugins/paths";

/** Shared by the DOM views and the canvas. Paths are local, versioned SVG assets. */
export const ICONS = {
  lambda: ["aws/lambda", "AWS Lambda"],
  gateway: ["aws/api-gateway", "Amazon API Gateway"],
  webSocket: ["generic/cable", "WebSocket"],
  /** White full-duplex arrows (⇄), for the WebSocket blue badge on a WebSocket Lambda's plaque. */
  webSocketBadge: ["generic/duplex-white", "WebSocket"],
  event: ["generic/zap", "Event invocation"],
  /** The event glyph in dark ink, for the yellow badge on an event Lambda's plaque. */
  eventBadge: ["generic/zap-dark", "Event invocation"],
  customResource: ["generic/stack-hooks-logo-final", "Custom Resource"],
  internetGateway: ["aws/internet-gateway", "VPC internet gateway"],
  natGateway: ["aws/nat-gateway", "VPC NAT gateway"],
  endpoint: ["aws/vpc-endpoint", "VPC endpoint"],
  service: ["aws/ecs", "Amazon ECS"],
  task: ["aws/fargate", "AWS Fargate"],
  workflow: ["aws/step-functions", "AWS Step Functions"],
  agent: ["aws/agentcore", "Amazon Bedrock AgentCore"],
  stack: ["aws/cloudformation", "AWS CloudFormation stack"],
  unattached: ["generic/unplug", "Not created in application.ts"],
  /** Error badges use the white cross on red in light mode and the red cross on graphite in dark mode. */
  error: ["generic/x", "Error"],
  errorBadge: ["generic/x-white", "Error"],
  warning: ["generic/triangle-alert", "Warning"],
  managed: ["generic/lock-keyhole", "Framework managed"],
  table: ["aws/dynamodb", "Amazon DynamoDB"],
  bucket: ["aws/s3", "Amazon S3"],
  queue: ["aws/sqs", "Amazon SQS"],
  topic: ["aws/sns", "Amazon SNS"],
  bus: ["aws/eventbridge", "Amazon EventBridge"],
  userpool: ["aws/cognito", "Amazon Cognito"],
  database: ["aws/rds", "Amazon RDS"],
  postgres: ["generic/database", "Local PostgreSQL"],
  secret: ["aws/secrets-manager", "AWS Secrets Manager"],
  group: ["generic/folder-tree", "Resource group"],
  input: ["generic/sliders-horizontal", "Configuration input"],
  envFile: ["generic/file-code", "Deployment environment file"],
  value: ["generic/braces", "Stack value"],
  construct: ["generic/box", "CDK construct"],
  route: ["generic/route", "Framework route"],
  identityCenter: ["aws/endpoints/iam-identity-center", "AWS IAM Identity Center"],
  iam: ["aws/endpoints/identity-and-access-management", "AWS Identity and Access Management"],
} as const;

export type IconKey = keyof typeof ICONS;
export const iconUrl = (key: IconKey): string => `${basePath()}icons/${ICONS[key][0]}.svg`;

/**
 * A resource icon's corner badges, as the map paints them (`iconBadges` in `scene/build.ts`):
 * a role, issue or service badge at the lower right and, when that corner is taken, the role or
 * ownership lock at the lower left. `EntityIcon` draws the same badges beside a name.
 */
export interface IconBadges {
  readonly right?: IconKey;
  readonly left?: IconKey;
  /** Service artwork that fills the right badge: a VPC endpoint's service. */
  readonly artwork?: string;
}

/** Full-bleed artwork fills the badge. Other icons are inset on a plate. */
export const carriesOwnTile = (key: IconKey): boolean => key === "customResource" || ICONS[key][0].startsWith("aws/");

/** Service badge on a VPC endpoint; reuse the same local service artwork as nodes. */
export function endpointServiceIcon(service: string): IconKey {
  const icons: Readonly<Record<string, IconKey>> = {
    s3: "bucket", dynamodb: "table", lambda: "lambda", ecs: "service",
    "ecs-agent": "service", "ecs-telemetry": "service",
    sqs: "queue", sns: "topic", events: "bus", states: "workflow",
    secretsmanager: "secret", rds: "database", "rds-data": "database",
    "cognito-idp": "userpool", "bedrock-agentcore": "agent",
  };
  return icons[service] ?? icons[service.split(".")[0]!] ?? "construct";
}

export function targetIcon(target: ModelTarget): IconKey {
  return target.kind;
}

export function routeIcon(_route: ModelRoute): IconKey {
  return "gateway";
}

export function resourceIcon(resource: ModelResource): IconKey {
  if (resource.kind !== "member") return resource.kind;
  const type = resource.typeText ?? "";
  if (/UserPool/.test(type)) return "userpool";
  if (/Table/.test(type)) return "table";
  if (/Bucket/.test(type)) return "bucket";
  if (/Queue/.test(type)) return "queue";
  if (/Topic/.test(type)) return "topic";
  if (/EventBus/.test(type)) return "bus";
  if (/Database|Cluster/.test(type)) return "database";
  if (/Secret/.test(type)) return "secret";
  if (type === "string") return "value";
  return "construct";
}
