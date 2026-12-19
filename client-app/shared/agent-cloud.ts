import { appIdProblem, deploymentNameProblem } from "aws-studio/deploy/targets";
import { isAwsProfileName } from "./aws-connections";
import type { AgentToolSelection } from "./agent-lab";
import type { StatusView, TargetView } from "./deploy";
import type { Mode } from "./model";

export type Binding = NonNullable<AgentToolSelection["cloud"]>;
type Target = Pick<TargetView, "name" | "mode" | "account" | "region" | "stage" | "appId">;

// Match the longest normal polling interval of the existing deployment observer.
export const CLOUD_OBSERVATION_TTL = 300_000;
const regions = [
  "us-east-1", "us-west-2", "ap-southeast-1", "ap-southeast-2", "ap-northeast-1", "eu-central-1", "eu-west-1", "eu-west-2",
];
export const cloudRegionAvailable = (region: string) => regions.includes(region);

export function isCloudBinding(value: unknown): value is Binding {
  const b = value as Binding;
  return !!b && typeof b === "object" && !Array.isArray(b) &&
    Object.keys(b).sort().join(",") === "account,deployment,observedAt,profile,region" &&
    isAwsProfileName(b.profile) && !/^-|\|/.test(b.profile) &&
    typeof b.account === "string" && /^\d{12}$/.test(b.account) && cloudRegionAvailable(b.region) &&
    typeof b.deployment === "string" && !deploymentNameProblem(b.deployment) &&
    typeof b.observedAt === "string" && Number.isFinite(Date.parse(b.observedAt)) &&
    new Date(b.observedAt).toISOString() === b.observedAt;
}

/** The UI previews eligibility. Studio repeats these checks with its own target and observation.
 * The binding contains only a reference to the observation. Stack names always come from Deploy. */
export function cloudScope(
  target: Target | undefined,
  cached: StatusView | undefined,
  binding: Binding,
  mode: Mode,
  visible?: (name: string) => boolean,
) {
  if (!isCloudBinding(binding)) return;
  const { account, region, profile, deployment, observedAt } = binding;
  if (!target || target.mode !== mode || target.name !== deployment ||
      (target.account && target.account !== account) || (target.region && target.region !== region) ||
      !target.appId || appIdProblem(target.appId) ||
      !target.stage || !/^[a-z][a-z0-9-]{0,127}$/.test(target.stage)) return;
  const detail = cached?.detail;
  if (!cached || cached.deployment !== deployment || cached.observedAt !== observedAt ||
      cached.context?.profile !== profile || cached.context.account !== account || cached.context.region !== region ||
      typeof cached.context.arn !== "string" ||
      !/^arn:aws:(?:iam|sts)::[0-9]{12}:[A-Za-z0-9+=,.@_:/-]{1,512}$/.test(cached.context.arn) ||
      cached.context.arn.split(":")[4] !== account ||
      !detail || detail.name !== deployment || detail.mode !== mode || detail.account !== account ||
      detail.region !== region || detail.appId !== target.appId || detail.stage !== target.stage ||
      !["ready", "failed", "rolled-back", "in-progress"].includes(detail.state?.kind) || !Array.isArray(detail.stacks))
    return;
  const stacks = detail.stacks.filter(stack =>
    stack?.evidence === "tags" && stack.identity?.deployment === deployment && stack.identity.mode === mode &&
    typeof stack.status === "string" && /^[A-Z_]{1,80}$/.test(stack.status) &&
    typeof stack.name === "string" && /^[A-Za-z][A-Za-z0-9-]{0,127}$/.test(stack.name) &&
    !/\d{12}/.test(stack.name) && (!visible || visible(stack.name)));
  if (stacks.length) return { actor: cached.context.arn, appId: target.appId, stage: target.stage, mode, stacks };
}
export type Scope = NonNullable<ReturnType<typeof cloudScope>>;
