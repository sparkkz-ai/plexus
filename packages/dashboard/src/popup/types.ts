import type { Ref } from "../../../plexus/src/dashboard/shell/assets/card/refs.js";

export type Run = {
  run: string;
  job?: string;
  status: string;
  tier: string;
  mode?: string;
  started: string | null;
  ended: string | null;
};

export type Session = {
  id: string;
  role: string;
  job: string | null;
  run: string | null;
  name?: string;
  state: string;
  host: string;
  started: string | null;
};

export type InFlight = {
  jobs?: {
    id: string;
    title?: string;
    status: string;
    waiting_on?: string | null;
    line?: string | null;
    needs_you?: boolean;
  }[];
  watched?: {
    ref?: Ref;
    title?: string;
    url?: string | null;
    state?: string;
    state_label?: string;
    assignee?: string | null;
    blocked?: boolean;
  }[];
  watch?: { refreshed?: string | null; complete?: boolean };
  items?: string;
};

export type Job = {
  id: string;
  type: string;
  status: string;
  outcome: string | null;
  title: string;
  labels: string[];
  project?: string;
  refs: (Ref & { role?: string })[];
  waiting_on: string | null;
  rev: string;
  sections: Record<string, string>;
  charter: string | null;
  notes?: string[];
  runs?: Run[];
  sessions?: Session[];
  in_flight?: InFlight;
};

/** An outward action about the job. */
export type JobAction = {
  id: string;
  integration: string;
  action: string;
  summary: string | null;
  state: string;
  created: string;
  updated: string;
};

export type Reminder = { id: string; at: string; text: string };

/** A reference with what its system says about it. */
export type RefInfo = {
  ref?: Ref;
  url?: string | null;
  title?: string | null;
  state?: string | null;
};

export type JobData = {
  job: Job;
  refs: RefInfo[];
  outbox: JobAction[];
  reminders: Reminder[];
  types: string[];
};
