import { iconSize } from "../ui/iconSizes";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import type { LinkId, ReviewPlan, ReviewScope } from "aws-studio/contract-chain/graphql-chain";
import type { GraphQLDocument } from "../../shared/graphql-workspace";
import { codingTaskActive } from "../../shared/agent-runtime";
import type { ContractUpdateProgress } from "../../shared/api";
import { Elapsed } from "./deploy/ActivityClock";
import { graphqlChainApi } from "../graphql-chain-api";
import { graphqlWorkspaceApi } from "../graphql-workspace-api";
import { graphQLCodingDrafts, prepareContractRun, propagationPrompt } from "../graphql-chain-agent-request";
import { CONTRACT_STAGES, contractLinkForStage, contractStageForLink, nextContractStage, type ContractStage } from "../../shared/contract-propagation";
import { openCodingTask, prepareCodingTask } from "../coding-task-navigation";
import { useCodingTasks } from "../agent-tasks";
import { api } from "../api";
import { codegenProofRecovery, ledgerStatus, stageSettled, stageStatus, type ChainAvailability } from "../graphql-chain";
import { chainNextStep, type ChainAction } from "../graphql-chain-next-step";
import { ApiError } from "../http";
import { AppWindow, CircleHelp, ClipboardCheck, Compass, FileCode2, PenLine, RefreshCw } from "lucide-react";
import { useStudio } from "../studio";
import { Button, buttonClasses } from "../ui/Button";
import { cx } from "../ui/classes";
import { iconButtonClasses } from "../ui/IconButton";
import { Notice, workspaceToolbarClasses } from "../ui/Surface";
import { DocumentCard, documentCardTitleClasses, documentSupportClasses, pageWidthClasses } from "./DocumentUI";
import { RetryNotice } from "./RetryNotice";
import { WorkbenchDialog, workbenchEmptyClasses, workbenchPageClasses } from "./WorkbenchUI";
import { GraphQLChainBand } from "./graphql/GraphQLChainBand";
import { acknowledgeLabel, GraphQLChainDetails, GraphQLChainHistory } from "./graphql/GraphQLChainDetails";
import { GraphQLChainDecisionReview, GraphQLChainReview, type ContractReviewDecisions } from "./graphql/GraphQLChainReview";
import { contractPrimaryClasses, GraphQLContractWorkflow } from "./graphql/GraphQLContractWorkflow";
import { GraphQLHelp } from "./graphql/GraphQLHelp";
import { GraphQLSchema } from "./graphql/GraphQLSchema";
import { GraphQLClient } from "./graphql/GraphQLClient";
import { GraphQLExplorer, type PreparedGraphQLDocument } from "./graphql/GraphQLExplorer";
import { NavigationStrip, navigationItemClasses } from "./NavigationStrip";
import { PluginGraphQL } from "../plugins/slots";

export type GraphQLSection = "schema" | "explorer" | "client";
const sectionLinks: Readonly<Record<GraphQLSection, LinkId>> = { schema: "prisma-pothos", explorer: "pothos-generated", client: "generated-client" };
const linkSections: Readonly<Record<LinkId, GraphQLSection>> = { "prisma-pothos": "schema", "pothos-generated": "explorer", "generated-client": "client" };
/** Schema shares Database's Schema icon; Run in Explorer reuses the Explorer compass. */
const sections = [
  { id: "schema", label: "Schema", icon: FileCode2 },
  { id: "explorer", label: "Explorer", icon: Compass },
  { id: "client", label: "Client", icon: AppWindow },
] as const;

export function GraphQL() {
  // The chain follows saved source even while an Inspector draft keeps an older baseline.
  const { response: { snapshot }, live } = useStudio();
  const pathname = useLocation({ select: location => location.pathname });
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { readonly document?: string; readonly contractUpdate?: string };
  const section: GraphQLSection = pathname.endsWith("/explorer") ? "explorer" : pathname.endsWith("/client") ? "client" : "schema";
  return <GraphQLWorkspace repositoryRoot={snapshot.repositoryRoot} snapshotRevision={snapshot.revision} section={section} initialDocumentId={search.document}
    updateProgress={live.contractUpdate} contractUpdate={search.contractUpdate} onContractUpdateStarted={() => { void navigate({ to: `/graphql/${section}`, replace: true, search: previous => ({ ...previous, contractUpdate: undefined }) }); }}
    onOpenMigrationHistory={() => { void navigate({ to: "/database/history" }); }}
    onSectionChange={(next, document) => { void navigate({ to: `/graphql/${next}`, search: previous => ({ ...previous, document }) }); }} />;
}

export function GraphQLWorkspace({ repositoryRoot, snapshotRevision, section, initialDocumentId, onSectionChange, updateProgress, contractUpdate, onContractUpdateStarted, onOpenMigrationHistory }: { readonly repositoryRoot: string; readonly snapshotRevision: string; readonly section?: GraphQLSection; readonly initialDocumentId?: string; readonly onSectionChange?: (section: GraphQLSection, documentId?: string) => void; readonly updateProgress?: ContractUpdateProgress; readonly contractUpdate?: string; readonly onContractUpdateStarted?: () => void; readonly onOpenMigrationHistory?: () => void }) {
  const coding = useCodingTasks(true, repositoryRoot, { details: false });
  const [localSection, setLocalSection] = useState<GraphQLSection>("schema");
  const activeSection = section ?? localSection;
  const previousSection = useRef(activeSection);
  const [prepared, setPrepared] = useState<PreparedGraphQLDocument>();
  const scrollRegion = useRef<HTMLDivElement>(null);
  const loadedDocument = useRef<string | undefined>(undefined);
  const workspace = useQuery({ queryKey: ["graphql-workspace", repositoryRoot], queryFn: ({ signal }) => graphqlWorkspaceApi.load(signal), retry: false, staleTime: 0, refetchOnWindowFocus: "always" });
  useEffect(() => {
    if (initialDocumentId && loadedDocument.current !== initialDocumentId) {
      const document = workspace.data?.client.documents.find(item => item.id === initialDocumentId && item.executableSource && ["query", "mutation"].includes(item.kind));
      if (document) { loadedDocument.current = initialDocumentId; setPrepared({ id: crypto.randomUUID(), document }); }
    }
  }, [initialDocumentId, workspace.data]);
  const readMode = useRef<"cached" | "fresh" | "refresh">("cached");
  const refreshButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<FocusOptions | undefined>(undefined);
  const reviewOrigin = useRef<HTMLElement | null>(null);
  const restoreReviewOrigin = useRef(false);
  const chain = useQuery({
    queryKey: ["graphql-chain", repositoryRoot],
    queryFn: ({ signal }) => { const mode = readMode.current; readMode.current = "cached"; return graphqlChainApi.load(signal, mode); },
    retry: false, staleTime: 0, refetchOnWindowFocus: "always",
    refetchInterval: query => query.state.data?.fingerprints === "checking" || query.state.data?.inspection?.status === "checking" ? 500 : 2000,
  });
  const checking = chain.isFetching || chain.data?.inspection?.status === "checking";
  const reviewEvidenceCurrent = !chain.data?.inspection || chain.data.inspection.status === "ready";
  const { refetch } = chain;
  const approvalChecks = useRef({ repository: repositoryRoot, covered: new Set<string>(), observed: new Set<string>() });
  useEffect(() => {
    if (approvalChecks.current.repository !== repositoryRoot) approvalChecks.current = { repository: repositoryRoot, covered: new Set(), observed: new Set() };
    if (!coding.list.data || coding.listError) return;
    for (const task of coding.list.data.tasks) if (task.contract && task.contract.approval?.status !== "approved") approvalChecks.current.observed.add(task.id);
    if (chain.isFetching || chain.status === "pending" || chain.data?.inspection?.status === "checking" || chain.data?.fingerprints === "checking") return;
    const pending = coding.list.data.tasks.filter(task => task.contract?.approval?.status === "approved" && !approvalChecks.current.covered.has(task.id));
    if (!pending.length) return;
    const checkedAt = Date.parse(chain.data?.inspection?.checkedAt ?? "");
    // Cover the whole observed batch before requesting a check. Polling a failed
    // check cannot repeatedly restart it, including after a completed-task reload.
    for (const task of pending) approvalChecks.current.covered.add(task.id);
    if (chain.data?.inspection?.status === "ready" && pending.every(task => Date.parse(task.updatedAt) <= checkedAt)) return;
    // The watcher can publish matching hashes before the new approval's independent check.
    if (pending.every(task => !approvalChecks.current.observed.has(task.id) && task.contract && ledgerStatus(contractLinkForStage(task.contract.stage), chain.data?.nodes)?.shape === "passed")) return;
    readMode.current = "refresh"; void refetch(); void workspace.refetch();
  }, [repositoryRoot, coding.list.data, coding.listError, chain.data, chain.isFetching, chain.status, refetch, workspace.refetch]);
  const previousRevision = useRef(snapshotRevision);
  // Until the server says otherwise, the last read describes saved source. A source change or an explicit
  // check outdates it until the read they start completes; a background read alone (a focus refetch takes
  // seconds) leaves it standing, so the contract card stays put while its actions pause. Read completion,
  // not update time, ends the wait: identical responses keep their data and the clock may not advance.
  const [readOutdated, setReadOutdated] = useState(false);
  const wasFetching = useRef(chain.isFetching);
  useEffect(() => {
    if (wasFetching.current && !chain.isFetching) setReadOutdated(false);
    wasFetching.current = chain.isFetching;
  }, [chain.isFetching]);
  const savedSourceCurrent = reviewEvidenceCurrent && !readOutdated;
  const checkedPrisma = chain.data?.nodes.find(node => node.id === "prisma")?.fingerprint;
  const checkedPothos = chain.data?.nodes.find(node => node.id === "pothos")?.fingerprint;
  const inventoryEligible = !chain.error && chain.data?.fingerprints === "ready" && checkedPrisma?.status === "available"
    && ledgerStatus("prisma-pothos", chain.data.nodes)?.shape !== "passed";
  const inventory = useQuery({
    queryKey: ["contract-private-models", repositoryRoot, snapshotRevision, checkedPrisma, checkedPothos],
    queryFn: ({ signal }) => graphqlChainApi.privateModels(signal),
    enabled: inventoryEligible, retry: false, staleTime: 0, refetchOnWindowFocus: "always",
  });
  const privatePlan = inventoryEligible ? inventory.data : undefined;
  const coverageCurrent = chain.data?.inspection?.status === "ready" && savedSourceCurrent && !chain.error;
  // Migration packages and deployed storage have a separate authority. Read
  // their source-only coverage once per checked schema, never on each poll.
  const migrationCoverage = useQuery({
    queryKey: ["database-migration-coverage", repositoryRoot, snapshotRevision, checkedPrisma?.status === "available" ? checkedPrisma.value : null],
    queryFn: ({ signal }) => graphqlChainApi.migrationCoverage(signal),
    enabled: !!coverageCurrent, retry: false, refetchOnWindowFocus: false,
  });
  const migration = coverageCurrent ? migrationCoverage.data : undefined;
  const migrationNeedsReview = migration?.status === "needed" || migration?.status === "review";
  const migrationLink = (label: string) => <a href="/database/history" className={buttonClasses({ variant: "quiet" })} onClick={event => {
    if (onOpenMigrationHistory && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onOpenMigrationHistory(); }
  }}>{label}</a>;
  // A network read pauses actions without erasing current evidence. Known source
  // changes and explicit checks hide superseded observations until that read ends.
  const checkingEvidence = readOutdated || chain.data?.inspection?.status === "checking";
  const readingHashes = !chain.error && (chain.isPending || chain.data?.fingerprints === "checking");
  const checkingChain = readingHashes || checkingEvidence;
  const reviewRevision = savedSourceCurrent && !chain.error && !readingHashes ? chain.data?.revision : undefined;
  const baselineAvailable = !!reviewRevision && !!chain.data?.links.some(item =>
    item.id === "prisma-pothos" && item.actions.some(action => action.kind === "acknowledge" && action.scope.kind === "baseline"));
  const loadingChain = chain.isPending && !chain.isFetched;
  const taskHistoryUnavailable = Boolean(coding.listError);
  useEffect(() => {
    if (previousRevision.current !== snapshotRevision) { previousRevision.current = snapshotRevision; setReadOutdated(true); void refetch(); void workspace.refetch(); }
  }, [snapshotRevision, refetch, workspace.refetch]);
  const [selected, setSelected] = useState<LinkId | null | undefined>(undefined);
  useLayoutEffect(() => { if (scrollRegion.current) scrollRegion.current.scrollTop = 0; }, [activeSection]);
  useEffect(() => {
    if (previousSection.current !== activeSection) { previousSection.current = activeSection; setSelected(sectionLinks[activeSection]); }
  }, [activeSection]);
  const [review, setReview] = useState<ReviewPlan>();
  const [decisionReview, setDecisionReview] = useState<{ readonly scope: Exclude<ReviewScope, { readonly kind: "model" }>; readonly expectedRevision: string }>();
  const [pending, setPending] = useState<"idle" | "reviewing" | "recording">("idle");
  const [codegenWork, setCodegenWork] = useState<{ readonly kind: "regenerate" | "renew" | "update"; readonly from: "header" | "card" }>();
  const codegenButton = useRef<HTMLButtonElement>(null);
  const updating = codegenWork?.kind === "update" || !!updateProgress;
  const regenerating = codegenWork !== undefined || updating;
  const regenerationRunning = useRef(false);
  const [problem, setProblem] = useState<string>();
  const [recorded, setRecorded] = useState<string | { update: string }>();
  const matchingLedger = chain.data?.fingerprints === "ready" && CONTRACT_STAGES.every(stage => ledgerStatus(contractLinkForStage(stage), chain.data?.nodes)?.shape === "passed");
  // Another tab or a reload can join a running update. Refresh its saved output
  // when it settles, without starting another verification or duplicating a local read.
  const joinedUpdate = useRef(false);
  useEffect(() => {
    if (updateProgress) { joinedUpdate.current = !regenerationRunning.current; return; }
    if (!joinedUpdate.current) return;
    joinedUpdate.current = false;
    void refetch(); void workspace.refetch();
  }, [updateProgress, refetch, workspace.refetch]);
  const [inspectInventory, setInspectInventory] = useState(false);
  const [help, setHelp] = useState(false);
  const continuedUpdate = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!contractUpdate) { continuedUpdate.current = undefined; return; }
    if (continuedUpdate.current === contractUpdate || chain.isFetching) return;
    continuedUpdate.current = contractUpdate;
    // Continuing a saved database edit is an explicit request to inspect. The
    // URL marker is consumed once, so routine polling and reload stay cheap.
    if (chain.data?.inspection?.status !== "checking") {
      setReadOutdated(true);
      readMode.current = "fresh";
      void refetch();
    }
    onContractUpdateStarted?.();
  }, [contractUpdate, chain.isFetching, chain.data?.inspection?.status, onContractUpdateStarted, refetch]);
  useEffect(() => {
    if (restoreFocus.current && pending === "idle" && !checking) { refreshButton.current?.focus(restoreFocus.current); restoreFocus.current = undefined; }
  }, [pending, checking, updating]);
  useEffect(() => {
    if (!review && !decisionReview && pending === "idle" && restoreReviewOrigin.current) {
      restoreReviewOrigin.current = false;
      (reviewOrigin.current?.isConnected ? reviewOrigin.current : refreshButton.current)?.focus();
    }
  }, [review, decisionReview, pending]);
  const selectedId = selected === undefined ? sectionLinks[activeSection] : selected;
  const link = chain.data?.links.find(item => item.id === selectedId);
  const restart = chain.error instanceof ApiError && chain.error.status === 404;
  const check = () => { setProblem(undefined); setRecorded(undefined); setReadOutdated(true); readMode.current = "fresh"; void chain.refetch(); void workspace.refetch(); };
  const changeSection = (next: GraphQLSection, documentId?: string) => { if (onSectionChange) onSectionChange(next, documentId); else setLocalSection(next); };
  const explore = (document: GraphQLDocument) => { setPrepared({ id: crypto.randomUUID(), document }); changeSection("explorer", document.id); };
  const prepareReview = async (scope: ReviewScope, expectedRevision: string, decisions?: ContractReviewDecisions) => {
    if (checking || pending !== "idle" || reviewRevision !== expectedRevision) return;
    setProblem(undefined); setRecorded(undefined); setPending("reviewing");
    try { setReview(await graphqlChainApi.review({ expectedRevision, scope, ...(decisions ? { decisions } : {}) })); setDecisionReview(undefined); }
    catch (error) { restoreReviewOrigin.current = true; setProblem(error instanceof Error ? error.message : "The review could not be prepared."); }
    finally { setPending("idle"); }
  };
  const acknowledge = async (scope: ReviewScope) => {
    if (!reviewRevision || pending !== "idle" || regenerating || (checking && scope.kind === "model")) return;
    reviewOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setProblem(undefined); setRecorded(undefined);
    if (scope.kind !== "model") { setDecisionReview({ scope, expectedRevision: reviewRevision }); return; }
    await prepareReview(scope, reviewRevision);
  };
  const accept = async () => {
    if (!review || checking || pending !== "idle" || reviewRevision !== review.expectedRevision) return;
    setProblem(undefined); setPending("recording");
    try {
      const result = await graphqlChainApi.accept({ reviewId: review.reviewId, expectedRevision: review.expectedRevision });
      // Acceptance revalidates the exact checked source. Refresh the new review
      // record using the cached evaluation when its source still matches.
      setReview(undefined); setRecorded(result.message); readMode.current = "refresh"; restoreFocus.current = {};
      await chain.refetch();
    } catch (error) { setProblem(error instanceof Error ? error.message : "The review could not be recorded."); }
    finally { setPending("idle"); }
  };
  const availability: ChainAvailability = readingHashes ? "loading" : chain.error || chain.data?.fingerprints === "failed" ? "failed" : "available";
  const statusOptions = { availability, checking: checkingEvidence, retained: !readOutdated };
  const statusForStage = (stage: ContractStage) => stageStatus(chain.data, contractLinkForStage(stage), statusOptions);
  const selectedStage = link ? contractStageForLink(link.id) : undefined;
  const standing = selectedStage ? statusForStage(selectedStage) : undefined;
  const nextStage = chain.data && !chain.error ? nextContractStage(chain.data) : null;
  const recovery = savedSourceCurrent && !chain.error ? codegenProofRecovery(chain.data) : undefined;
  const codegenLabel = codegenWork?.kind === "renew" ? "Renewing Codegen proof…" : codegenWork?.kind === "regenerate" ? "Regenerating GraphQL…" : recovery === "renew" ? "Renew Codegen proof" : "Regenerate GraphQL";
  const actionDisabled = (stage: ContractStage | "full") => {
    if (pending !== "idle" || baselineAvailable || updating) return true;
    const settled = (item: ContractStage) => stageSettled(statusForStage(item));
    if (stage === "full") return chain.isPending || readingHashes || CONTRACT_STAGES.every(settled);
    const status = statusForStage(stage);
    if (stage === "codegen") {
      if (recovery) return checkingChain || regenerating || checking;
      const generated = chain.data?.links.find(item => item.id === "pothos-generated");
      const apiStage = chain.data?.links.find(item => item.id === "prisma-pothos");
      if (savedSourceCurrent && (apiStage?.confidence.status === "failed" || apiStage?.confidence.status === "unavailable"
        || generated?.checks.documents.status === "failed" && generated.checks.documents.diagnostics.some(item => item.code === "INVALID_DOCUMENT"))) return true;
    }
    return readingHashes || settled(stage) || stage === "codegen" && (checkingChain || regenerating || status.label === "Waiting for upstream");
  };
  const draftContractTask = (stage: ContractStage | "full") => {
    if (actionDisabled(stage)) return;
    try { prepareCodingTask(repositoryRoot, { id: crypto.randomUUID(), prompt: graphQLCodingDrafts[stage].prompt }); }
    catch (error) { setProblem(error instanceof Error ? error.message : "The coding draft could not be opened."); }
  };
  // The project checkout gate is complete on return. A normal read refreshes
  // saved hashes without requiring Coding or repeating the tests in Studio.
  const runUpdate = async () => {
    if (regenerationRunning.current || checkingChain || pending !== "idle") return;
    regenerationRunning.current = true;
    setCodegenWork({ kind: "update", from: "header" });
    setProblem(undefined); setRecorded(undefined);
    try {
      const result = await api.command("contract:update", true, privatePlan?.digest);
      if (result.exitCode !== 0) throw new Error(result.output || "Contract update stopped.");
      setRecorded({ update: result.output });
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? "Restart Studio to use Update contract." : error instanceof Error ? error.message : "Contract update failed.");
    } finally {
      // Even a failed checkout test may follow successful file generation.
      await Promise.all([chain.refetch(), workspace.refetch(), ...(inventoryEligible ? [inventory.refetch()] : [])]);
      regenerationRunning.current = false; setCodegenWork(undefined);
      if (document.activeElement === document.body) restoreFocus.current = { preventScroll: true };
    }
  };
  const runCodegenAction = async (from: "header" | "card") => {
    if (regenerationRunning.current || actionDisabled("codegen")) return;
    regenerationRunning.current = true;
    setCodegenWork({ kind: recovery ?? "regenerate", from }); setProblem(undefined); setRecorded(undefined);
    try {
      if (recovery === "renew" && chain.data) {
        const result = await graphqlChainApi.renew({ expectedRevision: chain.data.revision, stage: "codegen", run: "stage", onlySelectedStage: true });
        if (result.status === "recorded") setRecorded(result.message);
        else setProblem("Codegen proof needs remediation. Check the current schema, documents and generated files before trying again.");
      } else {
        const result = await api.command("graphql:regenerate", true);
        if (result.exitCode !== 0) throw new Error(`GraphQL regeneration stopped. ${result.output.trim().slice(-4000)}`);
        setRecorded("GraphQL outputs regenerated.");
        void workspace.refetch();
      }
      // The header moves on to the next step, so its button goes away. Keep a keyboard user's place, but never pull focus from other work.
      const focused = document.activeElement;
      if (from === "header" && (!focused || focused === document.body || focused === codegenButton.current)) restoreFocus.current = { preventScroll: true };
      setReadOutdated(true); readMode.current = recovery === "renew" ? "refresh" : "fresh"; await chain.refetch(); setReadOutdated(false);
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? "Restart Studio to use this GraphQL action." : error instanceof Error ? error.message : "The Codegen action failed.");
      if (error instanceof ApiError && error.status === 409) { setReadOutdated(true); readMode.current = "fresh"; await chain.refetch(); setReadOutdated(false); }
    } finally { regenerationRunning.current = false; setCodegenWork(undefined); }
  };
  const contractTasks = coding.list.data?.tasks.filter(task => task.contract && task.status !== "rejected") ?? [];
  const contractTask = contractTasks.find(task => codingTaskActive(task) || task.contract?.approval?.status === "checking" || task.status === "recovery_required")
    ?? contractTasks.find(task => task.status === "awaiting_review" && (!reviewRevision || task.contract?.context.sourceRevision === reviewRevision)) ?? contractTasks[0];
  const directReview = reviewRevision && (nextStage === "api" || nextStage === "client")
    ? chain.data?.links.find(item => item.id === contractLinkForStage(nextStage))?.actions.find(action => action.kind === "acknowledge" && action.scope.kind === nextStage)
    : undefined;
  const canPrepare = !baselineAvailable && !!reviewRevision && !!nextStage && chain.data?.inspection?.status === "ready"
    && chain.data.fingerprints === "ready" && chain.data.record !== "invalid";
  const suggested = chainNextStep({
    chain: chain.error ? undefined : chain.data, availability, checking: checkingEvidence, baseline: baselineAvailable,
    codegen: recovery ?? (actionDisabled("codegen") ? undefined : "regenerate"),
    review: directReview?.kind === "acknowledge" && directReview.scope.kind !== "baseline" && directReview.scope.kind !== "model" ? directReview.scope.kind : undefined,
    propagate: canPrepare, task: contractTask, taskHistoryUnavailable, work: updating ? "update" : codegenWork?.kind,
  });
  const showInventory = !!privatePlan && !suggested.exclusive && !checkingChain && !regenerating && !baselineAvailable;
  const step = showInventory && suggested.action !== "task" && chain.data?.inspection?.status !== "failed"
    ? { action: "update" as const, message: `Keep ${privatePlan.models.join(", ")} out of GraphQL? Update the access test and run all contract checks.` }
    : suggested;
  // The step is filled and closes the row at the header's trailing edge. In a narrow column the row starts beneath the
  // title, so the step opens it instead. The order is visual: a button keeps its element, and so its focus, as steps change.
  const lead = (action: ChainAction) => step.action === action
    ? { variant: "primary" as const, className: cx(contractPrimaryClasses, "order-first @min-[960px]:order-last") }
    : { variant: "quiet" as const };
  const settledChain = !!chain.data && CONTRACT_STAGES.every(stage => stageSettled(stageStatus(chain.data, contractLinkForStage(stage), { availability: "available", checking: false, retained: true })));
  // Hashes that are still being read hold the place of the draft they may call for, so the row does not reflow.
  const offerDraft = readingHashes || !settledChain && !baselineAvailable && !suggested.exclusive;
  const preparePropagation = () => {
    if (!chain.data || !canPrepare) return;
    setProblem(undefined);
    try { prepareCodingTask(repositoryRoot, { id: crypto.randomUUID(), prompt: propagationPrompt, contract: prepareContractRun(chain.data) }); }
    catch (error) { setProblem(error instanceof Error ? error.message : "Could not prepare contract propagation. Check saved source again."); }
  };
  return (
    <div data-ui="graphql-workbench" className="flex h-full min-h-0 flex-col overflow-hidden">
      <h1 className="sr-only">GraphQL</h1>
      <div data-ui="workspace-toolbar graphql-navigation" className={cx(workspaceToolbarClasses, "flex flex-none items-center justify-between gap-2")}>
        <NavigationStrip className="min-w-0 flex-1" label="GraphQL sections" activeKey={activeSection}>
          {sections.map(item => <a key={item.id} href={`/graphql/${item.id}`} className={navigationItemClasses} aria-current={activeSection === item.id ? "page" : undefined} onClick={event => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); changeSection(item.id); } }}>
            <item.icon size={iconSize.label} aria-hidden />
            {item.label}
          </a>)}
        </NavigationStrip>
        <button type="button" data-ui="graphql-help-toggle" className={cx(iconButtonClasses(), "shrink-0 border-transparent bg-transparent text-graphite")} title="How this works" aria-label="How this works" aria-haspopup="dialog" aria-expanded={help} aria-controls={help ? "graphql-workbench-help" : undefined} onClick={() => setHelp(true)}>
          <CircleHelp size={16} aria-hidden />
        </button>
      </div>
      {help ? <GraphQLHelp onClose={() => setHelp(false)} /> : null}
      <div ref={scrollRegion} data-ui="graphql-scroll" className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        <GraphQLChainBand chain={chain.data} selected={selectedId} focused={sectionLinks[activeSection]} availability={availability} status={updateProgress?.message ?? step.message} statusAction={<>
          {updateProgress ? <span className="tabular-nums"><Elapsed since={updateProgress.startedAt} /> elapsed</span> : null}
          {taskHistoryUnavailable ? <Button type="button" variant="link" className="text-ink" onClick={coding.retry}>Retry task history</Button> : null}
          {showInventory ? <Button type="button" variant="link" className="text-ink" onClick={() => setInspectInventory(true)}>Review test change</Button> : null}
        </>} checking={checkingEvidence || updating} retained={!readOutdated} onSelect={id => { const target = linkSections[id]; if (target !== activeSection) changeSection(target); else setSelected(selectedId === id ? null : id); }}
          actions={<>
            <Button ref={refreshButton} type="button" {...lead("check")} disabled={checkingChain || regenerating || pending !== "idle"} aria-busy={checkingChain} onClick={check}><RefreshCw size={14} aria-hidden className={checkingChain ? "motion-safe:animate-spin" : undefined} />
              {/* Both labels share one cell so the button keeps the wider width: a background check never re-wraps the header. */}
              <span className="grid">
                <span aria-hidden={checkingChain} className={cx("col-start-1 row-start-1", checkingChain && "invisible")}>Check again</span>
                <span aria-hidden={!checkingChain} className={cx("col-start-1 row-start-1", !checkingChain && "invisible")}>Checking…</span>
              </span>
            </Button>
            {!suggested.exclusive && !restart ? <Button type="button" {...lead("update")} disabled={checkingChain || regenerating || pending !== "idle" || !!chain.error || inventoryEligible && inventory.isPending || !!privatePlan && !showInventory} aria-busy={updating}
              title="Regenerate Prisma, Access Graph and GraphQL, run offline project checks and record passing hashes. No approval or migration."
              onClick={() => void runUpdate()}>{updating ? "Updating contract…" : showInventory ? "Keep private and update" : "Update contract"}</Button> : null}
            {offerDraft ? <Button type="button" {...lead("draft")} {...(readingHashes ? { className: "invisible" } : {})} disabled={actionDisabled("full")} onClick={() => draftContractTask("full")}><PenLine size={14} aria-hidden />{graphQLCodingDrafts.full.label}</Button> : null}
            {migrationNeedsReview ? migrationLink(migration?.status === "needed" ? "Plan migration" : "Review migrations") : null}
            {canPrepare && !suggested.exclusive ? <Button type="button" {...lead("propagate")} disabled={pending !== "idle" || regenerating || taskHistoryUnavailable} onClick={preparePropagation}>Propagate with agent</Button> : null}
            {baselineAvailable ? <Button type="button" {...lead("baseline")} disabled={pending !== "idle" || regenerating} onClick={() => void acknowledge({ kind: "baseline" })}><ClipboardCheck size={14} aria-hidden />{acknowledgeLabel({ kind: "baseline" })}</Button> : null}
            {step.action === "codegen" ? <Button ref={codegenButton} type="button" {...lead("codegen")} disabled={regenerating || actionDisabled("codegen")} aria-busy={regenerating} onClick={() => void runCodegenAction("header")}>{codegenLabel}</Button> : null}
            {step.action === "review" && directReview?.kind === "acknowledge" ? <Button type="button" {...lead("review")} disabled={pending !== "idle" || regenerating} onClick={() => void acknowledge(directReview.scope)}><ClipboardCheck size={14} aria-hidden />{acknowledgeLabel(directReview.scope)}</Button> : null}
            {step.action === "task" && contractTask ? <Button type="button" {...lead("task")} onClick={() => openCodingTask(repositoryRoot, contractTask)}>{suggested.label}</Button> : null}
          </>} />
        <div id="graphql-chain-detail" role="region" aria-label="Contract chain detail">
          <div data-ui="graphql-page" className={cx(pageWidthClasses, workbenchPageClasses, "pb-6")}>
            {loadingChain ? <DocumentCard aria-busy="true">
              <p role="status" className={documentCardTitleClasses}>Checking contract chain…</p>
              <div aria-hidden="true" className="grid gap-3">
                <span className="h-8 w-28 rounded-md bg-wash" />
                <span className="h-4 w-20 rounded-sm bg-wash" />
                <span className="h-5 max-w-prose rounded-sm bg-wash vp-560:h-16" />
                <span className="h-8 rounded-sm bg-wash" />
              </div>
            </DocumentCard> : null}
            {!chain.error && chain.data?.fingerprints === "failed" ? <Notice role="alert">Saved contract hashes are unavailable. Use Check again to retry.</Notice> : null}
            {chain.error ? <RetryNotice message={restart ? "Restart Studio, then reload this page to use the contract chain." : <>Couldn’t read the contract chain. {chain.error.message}</>} retryLabel="Try again" retrying={chain.isFetching} onRetry={check} /> : null}
            {problem && !review && !decisionReview ? <Notice role="alert" className="whitespace-pre-wrap">{problem}</Notice> : null}
            {typeof recorded === "string" || recorded && matchingLedger && !readOutdated && !chain.error
              ? <Notice role="status" tone="success">{typeof recorded === "string" ? recorded : recorded.update}</Notice> : null}
            {/* The open gate's stem lands on the review it opens, so that review is the first card under the chain. */}
            {!chain.error && link && selectedStage ? <GraphQLChainDetails link={link} standing={standing} baselinePending={baselineAvailable} offeredAbove={step.action === "review" ? "review" : step.action === "codegen" && codegenWork?.from !== "card" ? "codegen" : undefined} hashesMatch={ledgerStatus(link.id, chain.data?.nodes)?.shape === "passed"} verification={chain.data?.verification} proof={chain.data?.proof} proofCurrent={savedSourceCurrent} retained={!readOutdated} onAcknowledge={scope => { void acknowledge(scope); }} pending={pending === "idle" && (checking || regenerating) ? "checking" : pending} onDraft={draftContractTask} onRegenerate={() => void runCodegenAction("card")} codegenLabel={codegenLabel} regenerating={regenerating} actionDisabled={actionDisabled(selectedStage)} /> : null}
            {coverageCurrent && (migration || migrationCoverage.isError) ? <Notice tone={migrationNeedsReview ? "warning" : "neutral"} role="region" aria-label="Storage migration plan" className="grid gap-1">
              <strong className="text-label font-semibold">Storage migration plan · {migration?.status === "recorded" ? "Package recorded" : migration?.status === "needed" ? "Plan needed" : migration?.status === "review" ? "Review required" : "Evidence unavailable"}</strong>
              <p className={documentSupportClasses}>{migration?.message ?? "Migration history could not be read. Open History & migrations to inspect or retry."}</p>
              <p className={documentSupportClasses}>Run <code>npm run verify</code> in the application for full project verification, including migration-based tests when present.</p>
              {!migrationNeedsReview && migration?.status !== "recorded" ? <div>{migrationLink("History & migrations")}</div> : null}
            </Notice> : null}
            <GraphQLContractWorkflow stage={nextStage} baseline={baselineAvailable} guided={canPrepare} task={contractTask} taskCurrent={!coding.listError} sourceCurrent={!!chain.data && !chain.error && savedSourceCurrent} checking={regenerating || (nextStage !== null && actionDisabled(nextStage))} onStart={draftContractTask} onRegenerate={() => void runCodegenAction("card")} codegenLabel={codegenLabel} onOpen={task => openCodingTask(repositoryRoot, task)} openLabel={suggested.label} />
            {chain.data?.history ? <GraphQLChainHistory history={chain.data.history} /> : null}
            {!loadingChain && (workspace.isPending ? <p role="status" className={workbenchEmptyClasses}>Reading GraphQL source…</p> : workspace.error ? <RetryNotice message={<>Couldn’t read GraphQL source. {workspace.error.message}</>} retryLabel="Retry source read" retrying={workspace.isFetching} onRetry={() => { void workspace.refetch(); }} /> : workspace.data ? <>
              <div hidden={activeSection !== "schema"} inert={activeSection !== "schema"}><GraphQLSchema schema={workspace.data.schema} /></div>
              <div hidden={activeSection !== "explorer"} inert={activeSection !== "explorer"}><GraphQLExplorer client={workspace.data.client} repositoryRoot={repositoryRoot} visible={activeSection === "explorer"} prepared={prepared} /></div>
              <div hidden={activeSection !== "client"} inert={activeSection !== "client"}><GraphQLClient client={workspace.data.client} repositoryRoot={repositoryRoot} onExplore={explore} /></div>
            </> : null)}
            <PluginGraphQL />
          </div>
        </div>
      </div>
      {inspectInventory && privatePlan ? <WorkbenchDialog id="private-model-inventory" size="help" title="Private model test" onClose={() => setInspectInventory(false)}
        footer={<Button type="button" onClick={() => setInspectInventory(false)}>Back to contract</Button>}>
        <p className={documentSupportClasses}>Keep private and update adds these models to the test that requires them to stay out of GraphQL. It leaves API permissions and approvals alone.</p>
        <code className="wrap-anywhere">{privatePlan.file}</code>
        <div className="grid gap-2">
          <strong>Current list</strong><pre className="m-0 whitespace-pre-wrap wrap-anywhere">{privatePlan.previousList}</pre>
          <strong>Proposed list</strong><pre className="m-0 whitespace-pre-wrap wrap-anywhere">{privatePlan.nextList}</pre>
        </div>
      </WorkbenchDialog> : null}
      {decisionReview ? <GraphQLChainDecisionReview key={`${decisionReview.scope.kind}:${decisionReview.expectedRevision}`} scope={decisionReview.scope} expectedRevision={decisionReview.expectedRevision} currentRevision={reviewRevision} pending={pending === "reviewing" ? "reviewing" : checkingChain ? "checking" : chain.isFetching ? "reading" : "idle"} problem={problem} onBack={() => { if (pending === "idle") { restoreReviewOrigin.current = true; setDecisionReview(undefined); setProblem(undefined); } }} onPrepare={decisions => { void prepareReview(decisionReview.scope, decisionReview.expectedRevision, decisions); }} /> : null}
      {review ? <GraphQLChainReview review={review} pending={pending === "recording" ? "recording" : checking ? "checking" : "idle"} currentRevision={reviewRevision} problem={problem} onBack={() => { if (pending === "idle") { restoreReviewOrigin.current = true; setReview(undefined); setProblem(undefined); } }} onAccept={() => { void accept(); }} /> : null}
    </div>
  );
}
