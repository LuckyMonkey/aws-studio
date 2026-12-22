import { iconSize } from "../../ui/iconSizes";
import {
  dialogPrimaryActionClasses,
  dialogClasses,
  dialogHeaderClasses,
  dialogSubtitleClasses,
  dialogTitleClasses,
  dialogBodyClasses,
  dialogFooterClasses,
} from "../../inspector-ui";
import { cx } from "../../ui/classes";
import { buttonClasses } from "../../ui/Button";

import { TextInput } from "../../ui/FormControls";

import { flagClasses, sectionTitleClasses, planBannerClasses } from "./DeployUI";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { PlanView, ResourceChangeView } from "../../../shared/deploy";
import { deployApi } from "../../deploy/api";
import { DeploymentBadge } from "../DeploymentBadge";
import { shortStack } from "./format";
import { RuntimeMutationNotice, type RuntimeMutationGate } from "./RuntimeMutationNotice";
import { StackHookResults, StackHooks } from "./StackHooks";

function counts(changes: readonly ResourceChangeView[]): string {
  const of = (action: string) => changes.filter((change) => change.action === action).length;
  return (
    [
      ["add", of("add")],
      ["modify", of("modify")],
      ["remove", of("remove")],
    ]
      .filter(([, count]) => count)
      .map(([action, count]) => `${count} to ${action}`)
      .join(", ") || "no resource changes"
  );
}

const replaces = (change: ResourceChangeView) =>
  change.replacement === "True" || change.replacement === "Conditional";

function ChangeRow({ change }: { readonly change: ResourceChangeView }) {
  const risky =
    change.action === "remove" || replaces(change) || (change.stateful && change.action !== "add");
  return (
    <tr
      data-action={change.action}
      className={cx(
        "group/change",
        risky && "bg-[color-mix(in_srgb,var(--refuse-wash)_60%,transparent)]",
      )}
    >
      <td className="text-meta font-semibold tracking-[0.05em] whitespace-nowrap uppercase group-data-[action=add]/change:text-accept group-data-[action=remove]/change:text-refuse group-data-[action=modify]/change:text-local">
        {change.action}
      </td>
      <td>
        <code>{change.logicalId}</code>
      </td>
      <td className="min-w-[112px] text-graphite">{change.type.replace(/^AWS::/, "")}</td>
      <td>
        {change.replacement === "True" ? (
          <span data-ui="flag" className={flagClasses("bad")}>
            replaces
          </span>
        ) : change.replacement === "Conditional" ? (
          <span data-ui="flag" className={flagClasses("warn")}>
            may replace
          </span>
        ) : change.replacement === "Unknown" && change.action === "modify" ? (
          <span data-ui="flag" className={flagClasses()}>
            replacement unknown
          </span>
        ) : null}
        {change.stateful ? (
          <span data-ui="flag" className={flagClasses("warn")}>
            holds data
          </span>
        ) : null}
        {change.action === "remove" &&
        change.deletionPolicy &&
        change.deletionPolicy !== "Delete" ? (
          <span data-ui="flag" className={flagClasses()}>
            {change.deletionPolicy.toLowerCase()}
          </span>
        ) : null}
        {change.details?.length ? (
          <span className="block text-meta text-graphite">{change.details.join(", ")}</span>
        ) : null}
        {change.owner ? <span className="text-caption text-graphite">{change.owner}</span> : null}
        {change.before !== undefined || change.after !== undefined ? (
          <details>
            <summary>Inspect property values</summary>
            <div className="min-w-0 max-w-full [&_pre]:max-h-60 [&_pre]:max-w-full [&_pre]:overflow-auto [&_pre]:text-caption [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere">
              <strong>Before</strong>
              <pre>{JSON.stringify(change.before ?? null, null, 2)}</pre>
              <strong>After</strong>
              <pre>{JSON.stringify(change.after ?? null, null, 2)}</pre>
            </div>
          </details>
        ) : null}
        {/AWS::(EC2::(VPCEndpoint|NatGateway)|ECS::Service|RDS::DBInstance|ElasticLoadBalancingV2::LoadBalancer)/.test(
          change.type,
        ) && change.action !== "remove" ? (
          <span data-ui="flag" className={flagClasses("warn")}>
            ongoing AWS charges; review instance count, zones and usage
          </span>
        ) : null}
      </td>
    </tr>
  );
}

/**
 * A reviewed plan: what CloudFormation (or a template comparison) says will
 * change, what it cannot know, and the confirmation applying needs. Applying
 * deploys exactly what was reviewed; the deploy script refuses anything else.
 */
export function PlanReview(props: {
  readonly planKey: string;
  readonly onClose: () => void;
  readonly onApply: (plan: PlanView, confirm: string | undefined) => void;
  readonly prepareChangeSets?: {
    readonly deployment: string;
    readonly profile: string;
    readonly account: string;
    readonly region: string;
    readonly onPrepare: () => void;
  };
  readonly onDiscard: (plan: PlanView) => void;
  readonly canReplan?: (plan: PlanView, createSecrets: boolean) => boolean;
  readonly onReplan: (plan: PlanView, createSecrets: boolean) => void;
  readonly busy: string | undefined;
  /** Ordinary Deploy follows current source; explicit saved-artifact recovery may inspect older bytes. */
  readonly currentSource?: boolean;
  readonly returnFocusRef?: RefObject<HTMLButtonElement | null>;
  readonly runtimeGate?: RuntimeMutationGate;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const {
    data: plan,
    error,
    isPending,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["deploy", "plan", props.planKey],
    queryFn: () => deployApi.plan(props.planKey),
    retry: false,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    element.showModal();
    return () => {
      element.close();
      const target = props.returnFocusRef?.current ?? opener;
      if (target?.isConnected && !target.hasAttribute("disabled")) target.focus({ preventScroll: true });
    };
  }, []);

  const changes = plan?.stacks.flatMap((stack) => stack.changes) ?? [];
  const replacing = changes.filter(replaces);
  const removing = changes.filter((change) => change.action === "remove");
  const stateful = changes.filter((change) => change.stateful && change.action !== "add");
  const exportsInUse = plan?.stacks.flatMap((stack) => stack.exportsInUse) ?? [];
  const secretsChanging = plan?.secrets.filter((secret) => secret.action !== "unchanged") ?? [];
  const name = plan?.identity.deployment ?? "";
  const needsName = plan?.confirmation.level === "name";
  const sourceChanged = props.currentSource && plan?.synthesis?.current !== true;
  const ready = plan && !error && !plan.result && !plan.expired && !sourceChanged && plan.status === "ready";
  const productionTemplate = plan?.identity.mode === "prod" && plan.review === "template";
  const productionBlocked = plan?.identity.mode === "prod" && (removing.length > 0 || changes.some(change =>
    change.action === "modify" && (productionTemplate ? replaces(change) : change.replacement !== "False")));
  const applicable = ready && !productionTemplate && !productionBlocked;
  const target = props.prepareChangeSets;
  const prepare = ready && productionTemplate && !productionBlocked && target && plan.key === props.planKey
    && plan.synthesis?.current && plan.profile === target.profile && name === target.deployment
    && plan.identity.account === target.account && plan.identity.region === target.region ? target.onPrepare : undefined;
  const runtimeGate = plan?.identity.mode === "dev" ? props.runtimeGate : undefined;
  const discardWrites = plan && !plan.result && (plan.review === "change-set" || plan.stacks.some(stack => stack.changeSet));
  const canReplan = plan && !error && (props.canReplan?.(plan, false) ?? true);
  const needsSecrets = plan?.status === "needs-secrets" && !plan.result && !plan.expired;
  const canCreate = needsSecrets && !error && plan.synthesis?.current && props.canReplan?.(plan, true);
  const retry = plan && (plan.expired || plan.status === "blocked" || plan.result || sourceChanged || needsSecrets && !canCreate);

  return (
    <dialog
      ref={dialog}
      data-ui="plan-review"
      className={dialogClasses()}
      aria-labelledby="plan-title"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <header className={dialogHeaderClasses}>
        <h2
          className={cx(dialogTitleClasses, "flex flex-wrap items-center gap-2 wrap-anywhere")}
          id="plan-title"
        >
          Review deployment for {name || "…"}{" "}
          {plan ? <DeploymentBadge kind={plan.identity.mode} /> : null}
        </h2>
        {plan ? (
          <p className={dialogSubtitleClasses}>
            {plan.identity.account} · {plan.identity.region}
            {plan.profile ? ` · profile ${plan.profile}` : ""}
          </p>
        ) : null}
      </header>
      <div className={dialogBodyClasses} aria-busy={isPending}>
        {error ? (
          <div className="grid justify-items-start gap-2 [&>p]:m-0" role="alert">
            <p className="border-l-[3px] border-refuse py-0.5 pl-[10px]">
              {error instanceof Error ? error.message : String(error)}
            </p>
            <button
              className={buttonClasses({ variant: "quiet", size: "regular" })}
              onClick={() => void refetch()}
            >
              Try again
            </button>
          </div>
        ) : null}
        {isPending ? (
          <p className="text-graphite" role="status">
            Reading the plan…
          </p>
        ) : null}
        {plan ? (
          <>
            {plan.result ? (
              <p className={planBannerClasses(plan.result.status === "succeeded" ? "ok" : "warn")}>
                {plan.result.status === "succeeded" ? (
                  <Check size={iconSize.label} aria-hidden />
                ) : (
                  <AlertTriangle size={iconSize.label} aria-hidden />
                )}
                {plan.result.status === "succeeded"
                  ? "Infrastructure applied and verified in AWS. Application health is a separate check."
                  : plan.result.status === "partial"
                    ? `Applied. Still to plan now that their dependencies exist: ${plan.result.deferred.map((stack) => shortStack(stack, name)).join(", ")}.`
                    : plan.result.status === "export-failed"
                      ? "Infrastructure verified; exporting local settings failed. Retry the export separately."
                      : plan.result.status === "hook-failed"
                        ? "Infrastructure applied and verified in AWS. A production stack hook failed."
                        : `Deployment outcome: ${plan.result.status}. Inspect completed and remaining work before planning again.`}
              </p>
            ) : plan.status === "no-changes" ? (
              <p className={planBannerClasses("ok")}>
                <Check size={iconSize.label} aria-hidden /> Current assembly stacks have no template changes.
                Nothing to apply
                {plan.retainedStacks?.length ? "; other deployed stacks listed below are kept" : ""}
                . Drift and application health are separate checks.
              </p>
            ) : plan.status === "blocked" ? (
              <p className={planBannerClasses("bad")}>
                Analysis is incomplete. Resolve the review errors and plan again; applying is
                blocked.
              </p>
            ) : plan.status === "needs-secrets" ? (
              <div className={planBannerClasses("warn")}>
                <AlertTriangle size={iconSize.label} aria-hidden />
                <span>
                  A change set can only reference a secret that exists. Create{" "}
                  {secretsChanging
                    .filter((secret) => secret.action === "create")
                    .map((secret) => secret.name)
                    .join(", ")}{" "}
                  now so CloudFormation can plan against{" "}
                  {secretsChanging.filter((secret) => secret.action === "create").length === 1
                    ? "it. Nothing reads it"
                    : "them. Nothing reads them"}{" "}
                  until you apply.
                  {secretsChanging.some((secret) => secret.action === "update")
                    ? " Existing secrets with new values are not written now: they are updated when you apply the reviewed plan."
                    : ""}
                </span>
              </div>
            ) : plan.expired ? (
              <p className={planBannerClasses("warn")}>
                <AlertTriangle size={iconSize.label} aria-hidden /> This plan expired. Plan again: AWS may have
                changed since.
              </p>
            ) : null}
            {needsSecrets && canCreate ? (
              <p className={planBannerClasses("warn")}>
                Creating secrets writes to AWS and prepares new CloudFormation change sets for review. It does not deploy.
              </p>
            ) : needsSecrets && !sourceChanged ? (
              <p className={planBannerClasses("warn")}>
                Creating secrets requires the latest synthesis for this profile, account and region. Refresh status and synthesize again.
              </p>
            ) : null}
            {retry && discardWrites ? (
              <p className={planBannerClasses("warn")}>
                Synthesizing again discards this plan and any change sets it prepared in AWS. The new plan compares templates only.
              </p>
            ) : null}
            {sourceChanged && !plan.result && !plan.expired ? (
              <p className={planBannerClasses("warn")} role="alert">
                <AlertTriangle size={iconSize.label} aria-hidden /> {plan.synthesis?.reason ?? "Source changed since synthesis. Synthesize again before deploying."}
              </p>
            ) : null}
            {ready && productionBlocked ? (
              <p className={planBannerClasses("bad")} role="alert">
                Production blocks removals and possible replacements. Revise the changes and synthesize again.
              </p>
            ) : ready && productionTemplate ? (
              <p className={planBannerClasses("warn")}>
                {prepare
                  ? "Production requires a change set review. Preparing change sets synthesizes the current source again and writes CloudFormation change sets to AWS. It does not deploy. Review the new plan before deploying."
                  : "To prepare production change sets, refresh deployment status and open the latest plan for this profile, account and region. Synthesize again if the source changed."}
              </p>
            ) : null}
            {!productionTemplate && !props.currentSource && plan.synthesis?.current !== true && !plan.result ? (
              <p className={planBannerClasses("warn")}>
                <AlertTriangle size={iconSize.label} aria-hidden /> This review deploys previously saved templates and assets; newer source is not included.
              </p>
            ) : null}
            {plan.result?.problem ? (
              <p className="border-l-[3px] border-refuse py-0.5 pl-[10px]" role="alert">
                {plan.result.problem}
              </p>
            ) : null}
            {plan.result?.secretUpdates?.length ? (
              <p className="border-l-[3px] border-refuse py-0.5 pl-[10px]">
                Secret writes already performed: {plan.result.secretUpdates.join(", ")}. Runtime
                readers may already use these versions.
              </p>
            ) : null}
            {plan.result?.verification.stacks.map((stack) => (
              <p
                key={stack.name}
                className={
                  stack.problem ? "border-l-[3px] border-refuse py-0.5 pl-[10px]" : "text-caption"
                }
              >
                {shortStack(stack.name, name)}: {stack.problem ?? "template and identity verified"}
              </p>
            ))}
            {plan.retainedStacks?.length ? (
              <section aria-label="Deployed stacks kept">
                <h3>Deployed stacks outside this assembly — kept</h3>
                <p className="text-caption">
                  These remain in AWS, including their data and ongoing costs. Review identity-based
                  deletion separately; this plan does not remove them.
                </p>
                <ul>
                  {plan.retainedStacks.map((stack) => (
                    <li className="min-w-0" key={stack.name}>
                      <code>{stack.name}</code> · {stack.status}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section className="grid gap-2" aria-label="Deployment summary">
              <p className="m-0 text-body font-semibold">{counts(changes)} across {plan.stacks.filter(stack => !stack.noChanges).length} stack{plan.stacks.filter(stack => !stack.noChanges).length === 1 ? "" : "s"}.</p>
              {replacing.length || removing.length || stateful.length ? <p className={planBannerClasses("warn")}><AlertTriangle size={iconSize.label} aria-hidden /> {[replacing.length ? `${replacing.length} resource replacement${replacing.length === 1 ? "" : "s"} possible` : "", removing.length ? `${removing.length} resource${removing.length === 1 ? "" : "s"} removed` : "", stateful.length ? `${stateful.length} resource${stateful.length === 1 ? "" : "s"} holding data changed` : ""].filter(Boolean).join("; ")}.</p> : null}
              {exportsInUse.length ? <p className={planBannerClasses("warn")}><AlertTriangle size={iconSize.label} aria-hidden /> {exportsInUse.map(entry => `${entry.exportName} is ${entry.change} but imported by ${entry.importers.join(", ")}`).join("; ")}.</p> : null}
            </section>

            {plan.result?.stackHookRun ? <StackHookResults run={plan.result.stackHookRun} /> : <StackHooks hooks={plan.stackHooks} />}

            {plan.databaseConsequences?.length ? (
              <section aria-label="Database maintenance">
                <h3 className={sectionTitleClasses}>Database maintenance</h3>
                {plan.databaseConsequences.map(message => (
                  <p className={planBannerClasses("warn")} key={message}><AlertTriangle size={iconSize.label} aria-hidden /> {message}</p>
                ))}
              </section>
            ) : null}

            {plan.reviewEvidence?.problems.map((message) => (
              <p
                className="border-l-[3px] border-refuse py-0.5 pl-[10px]"
                role="alert"
                key={message}
              >
                {message}
              </p>
            ))}

            <section aria-label="Changes by stack">
              <h3 className={sectionTitleClasses}>Changes by stack</h3>
              <ul className="m-0 grid list-none gap-2 p-0">
                {plan.stacks.map((stack) => (
                  <li key={stack.name} className="min-w-0 rounded-md border border-rule bg-paper">
                    <button
                      className="group/stack grid min-h-9 w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-md border-0 bg-transparent px-3 py-2 text-left text-inherit wrap-anywhere enabled:hover:bg-wash disabled:cursor-default"
                      aria-expanded={stack.changes.length ? Boolean(open[stack.name]) : undefined}
                      onClick={() => setOpen({ ...open, [stack.name]: !open[stack.name] })}
                      disabled={!stack.changes.length}
                    >
                      <ChevronRight
                        size={14}
                        className="col-start-1 row-span-2 row-start-1 transition-transform duration-120 group-aria-expanded/stack:rotate-90 group-disabled/stack:invisible motion-reduce:transition-none"
                        aria-hidden
                      />
                      <strong className="col-start-2 min-w-0">
                        {shortStack(stack.name, name)}
                      </strong>
                      <span className="col-start-2 min-w-0 text-step-minus1 text-graphite group-enabled/stack:group-hover/stack:text-ink">
                        {stack.deferred
                          ? `deferred — ${stack.deferred}`
                          : stack.noChanges
                            ? "no changes"
                            : counts(stack.changes)}
                      </span>
                      {stack.changes.some(
                        (change) => replaces(change) || change.action === "remove",
                      ) ? (
                        <span
                          data-ui="flag"
                          className={cx(
                            flagClasses("bad", false),
                            "col-start-3 row-span-2 row-start-1 min-w-0 text-step-minus1",
                          )}
                        >
                          review
                        </span>
                      ) : null}
                    </button>
                    {open[stack.name] ? (
                      <div className="grid min-w-0 gap-3 border-t border-rule p-3">
                        <p className="m-0 text-caption text-graphite">
                          {stack.dependencies?.length
                            ? "Runs after: " +
                              stack.dependencies
                                .map((dependency) => shortStack(dependency, name))
                                .join(", ")
                            : "No stack prerequisites in this assembly."}
                        </p>
                        <div
                          className="max-w-full overflow-auto rounded-md border border-rule"
                          role="region"
                          aria-label={`Resource changes in ${shortStack(stack.name, name)}`}
                          tabIndex={0}
                        >
                          <table className="w-full min-w-[540px] border-collapse text-step-minus1 [&_:is(th,td)]:border-b [&_:is(th,td)]:border-rule [&_:is(th,td)]:p-2 [&_:is(th,td)]:text-left [&_:is(th,td)]:align-top [&_:is(th,td)]:wrap-anywhere [&_th]:bg-wash [&_th]:font-medium [&_th]:text-ink [&_tr:last-child_td]:border-b-0 [&_th:first-child]:whitespace-nowrap [&_td:nth-child(2)]:min-w-45 [&_td:nth-child(2)]:max-w-65 [&_td:last-child]:min-w-40">
                            <caption className="sr-only">
                              Resource changes in {shortStack(stack.name, name)}
                            </caption>
                            <thead>
                              <tr>
                                <th scope="col">Action</th>
                                <th scope="col">Resource</th>
                                <th scope="col">Type</th>
                                <th scope="col">Impact</th>
                              </tr>
                            </thead>
                            <tbody>
                              {stack.changes.map((change) => (
                                <ChangeRow key={change.logicalId} change={change} />
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>

            {plan.secrets.length ? (
              <section aria-label="Secrets">
                <h3 className={sectionTitleClasses}>
                  Secrets <span className="text-caption text-graphite">names only</span>
                </h3>
                <ul className="m-0 grid gap-1 pl-5 wrap-anywhere">
                  {plan.secrets.map((secret) => (
                    <li key={secret.name}>
                      <code>{secret.name}</code>{" "}
                      <span
                        className={flagClasses(secret.action === "unchanged" ? undefined : "warn")}
                      >
                        {secret.action}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {plan.dockerImages.length ? (
              <section aria-label="Images">
                <h3 className={sectionTitleClasses}>Container images</h3>
                <p className="text-caption text-graphite">
                  {plan.dockerImages.length} image{plan.dockerImages.length === 1 ? "" : "s"} built
                  with Docker if not already in ECR (
                  {[
                    ...new Set(plan.dockerImages.map((image) => shortStack(image.stack, name))),
                  ].join(", ")}
                  ).
                </p>
              </section>
            ) : null}
          </>
        ) : null}
      </div>
      <footer className={dialogFooterClasses}>
        {runtimeGate && (applicable || needsSecrets || discardWrites) ? <RuntimeMutationNotice gate={runtimeGate}
          focusAfterRemoval={() => applyButton.current && !applyButton.current.disabled ? applyButton.current : confirmationInput.current} /> : null}
        {plan && applicable && needsName ? (
          <label className="grid min-w-0 flex-[1_1_100%] gap-2 wrap-anywhere [&_input]:w-full [&_input]:min-w-0 [&_input]:font-mono">
            <span className="text-caption">
              Type <code>{name}</code> to apply: {plan.confirmation.reasons.join("; ")}.
            </span>
            <TextInput
              ref={confirmationInput}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              aria-label={`Type ${name} to apply`}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        ) : (
          <span className="text-refuse wrap-anywhere">{props.busy ?? ""}</span>
        )}
        <button
          className={buttonClasses({ variant: "quiet", size: "regular" })}
          onClick={props.onClose}
        >
          Close
        </button>
        {plan && !plan.result ? (
          <button
            className={buttonClasses({ variant: "quiet", size: "regular" })}
            onClick={() => props.onDiscard(plan)}
            disabled={Boolean(props.busy) || Boolean(discardWrites && (runtimeGate || !canReplan))}
          >
            Discard plan
          </button>
        ) : null}
        {plan && needsSecrets ? (
          <button
            data-variant="primary"
            className={cx(
              dialogPrimaryActionClasses,
              buttonClasses({ variant: "primary", size: "regular" }),
            )}
            onClick={() => { if (canCreate && !runtimeGate) props.onReplan(plan, true); }}
            disabled={isFetching || Boolean(props.busy) || Boolean(runtimeGate) || !canCreate}
          >
            Create secrets and plan again
          </button>
        ) : null}
        {plan && retry ? (
          <button
            data-variant="primary"
            className={cx(
              dialogPrimaryActionClasses,
              buttonClasses({ variant: "primary", size: "regular" }),
            )}
            onClick={() => { if (canReplan && (!runtimeGate || !discardWrites)) props.onReplan(plan, false); }}
            disabled={Boolean(props.busy) || Boolean(runtimeGate && discardWrites) || !canReplan}
          >
            Synthesize again
          </button>
        ) : null}
        {prepare ? (
          <button
            data-variant="primary"
            className={cx(dialogPrimaryActionClasses, buttonClasses({ variant: "primary", size: "regular" }))}
            disabled={isFetching || Boolean(props.busy)}
            onClick={prepare}
          >
            Prepare change sets
          </button>
        ) : null}
        {applicable ? (
          <button
            ref={applyButton}
            data-variant="primary"
            className={cx(
              dialogPrimaryActionClasses,
              buttonClasses({ variant: "primary", size: "regular" }),
            )}
            disabled={Boolean(props.busy) || Boolean(runtimeGate) || (needsName && typed !== name)}
            onClick={() => { if (!runtimeGate) props.onApply(plan, needsName ? typed : undefined); }}
          >
            Deploy {plan.identity.mode === "dev" ? "development" : "production"}
          </button>
        ) : null}
      </footer>
    </dialog>
  );
}
