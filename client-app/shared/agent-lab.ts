export type AgentLabProvider = "codex" | "claude";

export interface AgentLabModel {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly isDefault?: boolean;
}

/** Choices reported by the authenticated local CLI, never an application-owned catalog. */
export interface AgentLabModels {
  readonly provider: AgentLabProvider;
  readonly models: readonly AgentLabModel[];
  readonly source: "cli";
  readonly problem?: string;
}

export interface AgentGatewayCatalog {
  projectKey: string;
  groups: {
    id: string;
    label: string;
    tokens: number;
    scope: "local" | "aws";
    defaultEnabled: boolean;
    description: string;
    devOnly?: boolean;
    unavailable?: string;
  }[];
  skills: {
    name: string;
    description: string;
    layer: "studio" | "framework" | "project";
    defaultEnabled?: boolean;
  }[];
}

export interface AgentToolSelection {
  groups: string[];
  skills: string[];
  requestId: string;
  replay?: boolean;
  cloud?: { profile: string; account: string; region: string; deployment: string; observedAt: string };
}

export type AgentStreamEvent =
  | { type: "call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "result"; id: string; result: unknown; replayed?: boolean }
  | { type: "answer"; answer: string }
  | { type: "error"; error: string };
