import type { ViewContext } from "../../plexus/src/dashboard/shell/assets/views.js";

export type { ViewContext };

export type Effect = { text: string; loosens: boolean };

export type Action = {
  id: string;
  job: string | null;
  integration: string;
  action: string;
  target: Record<string, unknown>;
  content: unknown;
  summary: string;
  content_sha256: string;
  canonical: string;
  state: string;
  policy: string | null;
  chat_approval: boolean;
  preview: {
    title?: string;
    target_label?: string;
    url?: string;
    text?: string;
    lines?: string[];
    warnings?: string[];
  } | null;
  auto_skipped?: { rule: string | null; reason: string }[];
  created: string;
  rev: string;
};

export type ProposalFile = {
  path: string;
  change: "add" | "modify" | "delete";
  sha256: string | null;
  base_sha256: string | null;
  diff: string;
  text?: string;
};

export type Proposal = {
  id: string;
  job: string;
  name: string;
  state: string;
  reason: string;
  tier: "protected" | "custom";
  files: ProposalFile[];
  effects?: Effect[];
  restart?: string[];
  sha256: string;
  created: string;
};

/** What a detail view tells the screen. */
export type DetailProps<T> = {
  item: T;
  ctx: ViewContext;
  /** The item was decided; `message` says how. */
  onDone: (message: string) => void;
  /** Read the item again. */
  onReload: () => Promise<void>;
};
