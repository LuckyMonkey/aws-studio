import type { ModeModel } from "../../shared/model";
import type { ObservedModel, Presentation } from "../../shared/plugins";
import { assetUrl } from "./paths";

/** Pure presentation merge (no browser globals), shared by the page and its tests. */
/** Apply one mode's presentation to its model. Pure: the input model is not changed. */
export function applyPresentation(model: ModeModel, presentation: Presentation | undefined): ModeModel {
  if (!presentation) return model;
  const base: ModeModel = presentation.lensModel
    ? { ...model, targets: [], routes: [], resources: [], edges: [], workflows: [], gateways: [], triggers: [], networks: [], localServices: [], managedDatabase: undefined, databaseNetworkId: undefined, diagnostics: [] }
    : model;
  const add = (observed: ObservedModel | undefined) => observed ? {
    targets: observed.targets.map(target => {
      const decoration = presentation.decorations[target.ref];
      const artwork = decoration?.artwork ?? target.artwork?.url;
      return { ...target, ...(decoration?.label ? { title: decoration.label } : {}), ...(artwork ? { artwork: { url: assetUrl(artwork), alt: target.artwork?.alt ?? target.title } } : {}) };
    }),
    routes: observed.routes, resources: observed.resources, edges: observed.edges,
  } : { targets: [], routes: [], resources: [], edges: [] };
  const lens = add(presentation.lensModel);
  const overlays = add(presentation.overlays);
  // Decorations may also dress source targets (artwork, label); never their identity or source.
  const dressed = base.targets.map(target => {
    const decoration = presentation.decorations[target.ref];
    return decoration?.artwork ? { ...target, artwork: { url: assetUrl(decoration.artwork), alt: target.title } } : target;
  });
  return {
    ...base,
    targets: [...dressed, ...lens.targets, ...overlays.targets],
    routes: [...base.routes, ...lens.routes, ...overlays.routes],
    resources: [...base.resources, ...lens.resources, ...overlays.resources],
    edges: [...base.edges, ...lens.edges, ...overlays.edges],
  };
}
