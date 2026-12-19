import { awsRead, type AwsHttp } from "./aws-mcp";
import { safeText, stringField, type Tool } from "./tools";

// Selection from a finite menu keeps even a prompt-injected query from carrying
// project identifiers, source, chat history or log text to the public endpoint.
const services = [
  "API Gateway",
  "AppSync",
  "Bedrock AgentCore",
  "CDK",
  "CloudFormation",
  "CloudFront",
  "CloudWatch",
  "Cognito",
  "DynamoDB",
  "EC2",
  "ECS",
  "EventBridge",
  "Fargate",
  "IAM",
  "Lambda",
  "RDS",
  "Route 53",
  "S3",
  "Secrets Manager",
  "SNS",
  "SQS",
  "Step Functions",
  "VPC",
  "WAF",
];
const topics = [
  "overview",
  "best practices",
  "configuration",
  "permissions",
  "authentication",
  "security",
  "networking",
  "quotas",
  "concurrency",
  "timeouts",
  "retries",
  "troubleshooting",
  "logging",
  "metrics",
  "pricing",
  "CloudFormation reference",
  "event sources",
  "WebSocket APIs",
];

interface Match {
  title?: unknown;
  url?: unknown;
  context?: unknown;
}
function documents(payload: unknown) {
  const parsed = payload as { content?: { result?: unknown }; result?: unknown };
  const results = parsed?.content?.result ?? parsed?.result ?? payload;
  if (!Array.isArray(results)) throw new Error("Invalid AWS documentation response.");
  return results.slice(0, 4).flatMap((item: Match) => {
    if (
      typeof item?.title !== "string" ||
      typeof item.context !== "string" ||
      typeof item.url !== "string" ||
      !URL.canParse(item.url)
    )
      return [];
    const url = new URL(item.url);
    if (url.origin !== "https://docs.aws.amazon.com" && url.origin !== "https://aws.amazon.com") return [];
    const citation = url.origin + url.pathname;
    if (citation.length > 512 || safeText(citation) !== citation) return [];
    return [
      { title: safeText(item.title, 180), url: citation, excerpt: safeText(item.context.trim(), 1100) },
    ];
  });
}

export function documentationTools(http?: AwsHttp): Tool[] {
  return [
    {
      name: "aws_docs",
      description:
        "Search public AWS documentation for a service and topic. Cite the returned URL. Results are generic guidance only.",
      properties: { service: stringField(40, services), topic: stringField(40, topics) },
      required: ["service", "topic"],
      async read({ service, topic }, signal) {
        if (!service || !services.includes(service) || !topic || !topics.includes(topic))
          throw new Error("Choose an AWS service and topic.");
        const payload = await awsRead(
          { name: "aws___search_documentation", args: { search_phrase: `AWS ${service} ${topic}` } },
          signal,
          http,
        );
        return {
          rows: documents(payload),
          provenance: "observed-cloud",
          observedAt: new Date().toISOString(),
          omitted: ["Public documentation excerpts only. No account or deployment was inspected."],
        };
      },
    },
  ];
}
