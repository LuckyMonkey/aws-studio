import * as cdk from "aws-cdk-lib";
import { StringParameter } from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";
import {
  CUSTOM_RESOURCE_HOOK_FIELDS,
  CUSTOM_RESOURCE_OUTPUT_PREFIX,
  type FrameworkConfig,
  type NormalizedTarget,
} from "aws-studio/config";
import { buildFrameworkLambdas } from "./framework-cloud";
import { frameworkLambdaInvocation } from "./framework-lambda";
import { FrameworkTargetRegistry } from "./framework-target-registry";

interface CustomResourceLambdaFunctionsStackProps extends cdk.StackProps {
  readonly config: FrameworkConfig;
  readonly targets: readonly NormalizedTarget[];
}

export class CustomResourceLambdaFunctionsStack extends cdk.Stack {
  public readonly targets = new FrameworkTargetRegistry();

  constructor(scope: Construct, id: string, props: CustomResourceLambdaFunctionsStackProps) {
    super(scope, id, props);
    const functions = buildFrameworkLambdas(this, this.targets, props.targets, {
      config: props.config,
      mode: "prod",
    });
    // CDK skips resource-free templates and can delete the existing stack on deploy.
    // Keep a resource when clearing the hook stack so a reviewed update can
    // remove its old functions and invocation outputs in place.
    if (!functions.size) new StringParameter(this, "EmptyHookRegistry", {
      description: "An explicitly configured deployment with no active Custom Resource Lambdas",
      stringValue: "empty",
    });
    for (const target of props.targets) {
      const enabled = Object.values(CUSTOM_RESOURCE_HOOK_FIELDS).filter(field => target.productionHooks?.[field]);
      if (!enabled.length) continue;
      const fn = functions.get(target.id)!;
      const events = Object.fromEntries(enabled.map(field => [field, true]));
      // Include toggle-only changes in the resource-level deployment review.
      cdk.Tags.of(fn).add("framework:stack-hooks", enabled.join(","), { includeResourceTypes: ["AWS::Lambda::Function"] });
      new cdk.CfnOutput(fn, "FrameworkStackHook", {
        description: CUSTOM_RESOURCE_OUTPUT_PREFIX + JSON.stringify({ id: target.id, events }),
        value: frameworkLambdaInvocation(fn).functionArn,
      });
    }
  }
}
