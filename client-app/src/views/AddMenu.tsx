import { cx } from "../ui/classes";
import { wrapPopoverTab } from "../ui/Popover";
import { overlayRadiusClass, popoverTitleClasses } from "../ui/Surface";
import {
  Bot,
  Container,
  Database,
  Network,
  Plus,
  Route,
  SlidersHorizontal,
  SquareFunction,
  Workflow,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { CREATORS, type CreationKind } from "../../shared/creation";
import { accentCss, ICON_TINT, ISLAND_TRIM } from "../scene/look";
import { useStudio } from "../studio";
import { CreationWizard } from "./CreationWizard";
import { mapFloatingButtonClasses } from "./map-styles";

/**
 * Each option lights in the map's colour for what it creates: its service artwork's tint, or the island it
 * founds (a VPC) or joins (an input, on the input parameters and secrets island). Input takes the map's
 * configuration-input glyph.
 */
const options = [
  { kind: "function", icon: SquareFunction, tone: ICON_TINT.lambda },
  { kind: "vpc", icon: Network, tone: ISLAND_TRIM["island:vpc"]! },
  { kind: "database", icon: Database, tone: ICON_TINT.database },
  { kind: "workflow", icon: Workflow, tone: ICON_TINT.workflow },
  { kind: "service", icon: Container, tone: ICON_TINT.service },
  { kind: "task", icon: Container, tone: ICON_TINT.task },
  { kind: "gateway", icon: Route, tone: ICON_TINT.gateway, label: "API" },
  { kind: "agent", icon: Bot, tone: ICON_TINT.agent },
  { kind: "input", icon: SlidersHorizontal, tone: ISLAND_TRIM["island:inputs"]!, label: "Input parameter or secret" },
] satisfies { kind: CreationKind; icon: typeof Plus; tone: string; label?: string }[];

/** Creation shares the Inspector's guarded draft and complete diff review. */
export function AddMenu() {
  const { draft, draftState, live, snapshot } = useStudio();
  const creation = draft.creation();
  const hasDatabase = Object.values(snapshot.models).some(model => model.managedDatabase || model.databaseNetworkId);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const id = useId();
  const unavailable = Object.values(draftState.baseline.models).some(
    (model) => model.stale || model.status === "error",
  );
  const disabled = unavailable || !!draftState.busy || live.evaluating;
  const focusClasses = "focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-map-focus";

  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <>
      <div
        data-ui="landscape-add"
        data-presentation="floating"
        className="pointer-events-auto relative z-5 shrink-0"
        ref={root}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }}
      >
        {open ? (
          <div
            data-ui="landscape-add-menu"
            className={cx(
              overlayRadiusClass,
              "absolute right-0 bottom-[52px] max-h-[calc(100dvh-180px)] w-[min(320px,calc(100vw-48px))] overflow-y-auto overscroll-contain border p-4 shadow-popover vp-900:fixed vp-900:right-(--workspace-gutter) vp-900:bottom-[calc(var(--activity-drawer-visible,0px)+var(--activity-bar-height,40px)+16px)] vp-900:z-30 vp-900:max-h-[calc(100dvh-var(--activity-drawer-visible,0px)-var(--activity-bar-height,40px)-32px)] vp-900:w-[min(360px,calc(100vw-32px))]",
              "border-map-rule bg-map-panel text-map-ink",
            )}
            id={id}
            role="dialog"
            onKeyDown={wrapPopoverTab}
            aria-labelledby={`${id}-title`}
            aria-describedby={`${id}-description`}
          >
            <div
              data-ui="landscape-add-heading"
              className="flex items-center justify-between gap-3"
            >
              <h2 className={popoverTitleClasses} id={`${id}-title`}>
                Add to application
              </h2>
              <button
                ref={close}
                data-ui="landscape-add-close"
                className={cx(
                  focusClasses,
                  "flex size-8 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0",
                  "text-map-text hover:bg-map-hover",
                )}
                aria-label="Close add menu"
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus();
                }}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
            <p
              id={`${id}-description`}
              className="mt-2 mb-4 text-caption leading-[1.5] text-map-muted"
            >
              Choose what to add, configure it, then review the source changes.
            </p>
            {disabled ? (
              <p className="text-refuse wrap-anywhere" role="status">
                {unavailable
                  ? "Fix the configuration errors in Configuration health before adding resources."
                  : "Wait for the current validation to finish before adding a resource."}
              </p>
            ) : null}
            <div
              data-ui="landscape-add-options"
              className="grid auto-rows-fr grid-cols-2 gap-2"
              onKeyDown={(event) => {
                const items = [
                  ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "button:not(:disabled)",
                  ),
                ];
                const current = items.indexOf(event.target as HTMLButtonElement);
                if (current < 0) return;
                const moves: Record<string, number> = {
                  ArrowRight: 1,
                  ArrowLeft: -1,
                  ArrowDown: 2,
                  ArrowUp: -2,
                };
                const movement = moves[event.key];
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : movement === undefined
                        ? undefined
                        : (current + movement + items.length) % items.length;
                if (next === undefined) return;
                event.preventDefault();
                items[next]?.focus();
              }}
            >
              {options.filter(({ kind }) => kind !== "database" || !hasDatabase).map(({ kind, icon: Icon, tone, ...option }) => (
                <button
                  className={cx(
                    focusClasses,
                    "group flex min-h-12 min-w-0 cursor-pointer flex-row items-center gap-2 rounded-md border p-3 text-left text-caption transition-[background-color,border-color,color,box-shadow] duration-120 motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
                    // Neutral at rest; hover and keyboard focus light the option in its resource's colour, and a press deepens the wash.
                    "border-map-tile-rule bg-map-tile text-map-text enabled:hover:border-resource-rule enabled:hover:bg-resource-wash enabled:hover:text-map-title enabled:hover:shadow-resource focus-visible:border-resource-rule focus-visible:bg-resource-wash focus-visible:text-map-title focus-visible:shadow-resource enabled:active:bg-resource-press enabled:active:shadow-none",
                  )}
                  style={{ "--resource": accentCss(tone) } as CSSProperties}
                  key={kind}
                  disabled={disabled}
                  title={CREATORS[kind].help}
                  onClick={() => {
                    const start = () => {
                      draft.beginCreation(kind, kind === "gateway" ? { protocol: "http" } : undefined);
                      setOpen(false);
                    };
                    if (
                      creation?.resourceKind === kind ||
                      (kind === "function" && creation?.resourceKind === "tool") ||
                      (kind === "input" && creation?.resourceKind === "secret")
                    )
                      setOpen(false);
                    else draft.requestNavigation(start);
                  }}
                >
                  <Icon
                    size={18}
                    aria-hidden
                    className="shrink-0 transition-[color] duration-120 motion-reduce:transition-none group-enabled:group-hover:text-resource-ink group-focus-visible:text-resource-ink"
                  />
                  <span className="min-w-0 wrap-anywhere">
                    {"label" in option ? option.label : CREATORS[kind].label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <button
          ref={trigger}
          className={mapFloatingButtonClasses}
          aria-label="Add to application"
          title="Add to application"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            const show = () => setOpen((value) => !value);
            if (creation && !creation.environmentVariable) show();
            else draft.requestNavigation(show);
          }}
        >
          <Plus size={20} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {creation && !creation.environmentVariable && !open ? <CreationWizard entry={creation} back={() => setOpen(true)} /> : null}
    </>
  );
}
