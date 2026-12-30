// One plugin's settings: a form drawn from its config schema, its browser
// sign-in, and its secrets.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ApiError,
  NetworkError,
} from "../../../plexus/src/dashboard/shell/assets/api.js";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { createFieldsForm } from "../../../plexus/src/dashboard/shell/assets/schema-form.js";
import {
  buildFields,
  fieldErrors,
  saveCalls,
  secretRows,
  settingsOf,
} from "../../../plexus/src/dashboard/shell/assets/schema-form-data.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Loaded } from "../loader.tsx";
import { SecretRow, type TabProps, useTabLoader, Write } from "./parts.tsx";
import type { Plugin } from "./plugins.tsx";

const POLL_MS = 1500;

const hasForm = (plugin: Plugin) =>
  Object.keys(plugin.config_schema?.properties ?? {}).length > 0;

/** Whether a plugin has anything to set. */
export const hasSettings = (plugin: Plugin) =>
  hasForm(plugin) || Boolean(plugin.secrets?.length) || Boolean(plugin.oauth);

type Props = TabProps & {
  plugin: Plugin;
  restart: () => Promise<void>;
  refetch: () => Promise<void>;
};
type Shown = Record<string, { value: unknown; layer: string }>;
type Values = Record<string, unknown>;

export function PluginSettings(props: Props & { open: boolean }) {
  const { plugin, ctx, refetch, open } = props;
  const loader = useTabLoader<Shown>(
    props,
    async () => {
      const key = `plugins.${plugin.id}`;
      try {
        const reply = await ctx.api.read("config.show", { key });
        return { rev: reply.rev, result: reply.result.values };
      } catch (err) {
        // Nothing is set for this plugin yet.
        if (err instanceof ApiError && err.code === "not_found") {
          return { rev: Number.MAX_SAFE_INTEGER, result: {} };
        }
        throw err;
      }
    },
    /^(schedule\.run|plugin\.state|config\.changed)$/,
  );
  // Turning a plugin on or off, or signing in, may change its settings.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on these alone
  useEffect(() => {
    if (open) void loader.refetch();
  }, [open, plugin.state]);
  const [oauthSeen, setOauthSeen] = useState(0);
  return (
    <div className="pt-plugin" data-testid={`plugin-settings-${plugin.id}`}>
      <Loaded loader={loader}>
        {(shown) => (
          <>
            {hasForm(plugin) && (
              <Form
                {...props}
                shown={shown}
                saved={() => setOauthSeen(oauthSeen + 1)}
              />
            )}
            {plugin.oauth && (
              <SignIn
                {...props}
                seen={oauthSeen}
                changed={() => {
                  void refetch();
                  void loader.refetch();
                }}
              />
            )}
            {Boolean(plugin.secrets?.length) && <Secrets {...props} />}
          </>
        )}
      </Loaded>
    </div>
  );
}

function Form(props: Props & { shown: Shown; saved: () => void }) {
  const { plugin, ctx, shown, saved, restart } = props;
  const box = useRef<HTMLDivElement>(null);
  const form = useRef<ReturnType<typeof createFieldsForm> | null>(null);
  /** What the form was drawn with, or last saved. */
  const before = useRef<Values>({});
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  // Drawn again for new values, unless it is being edited.
  useLayoutEffect(() => {
    const { values, layers } = settingsOf(shown, plugin.id);
    if (form.current) {
      const read = form.current.read();
      if (
        !read.ok ||
        saveCalls(plugin.id, before.current, read.value).length > 0
      ) {
        return;
      }
    }
    before.current = values;
    form.current = createFieldsForm({
      fields: buildFields(plugin.config_schema ?? {}, values, layers),
      values,
      idBase: `px-pf-${plugin.id}`,
    });
    box.current?.replaceChildren(form.current.el);
  }, [shown, plugin.id, plugin.config_schema]);

  const save = async () => {
    if (!form.current) return;
    setStatus("");
    const read = form.current.read();
    form.current.showErrors(new Map());
    if (!read.ok) return setStatus("Fix the marked fields first.");
    const calls = saveCalls(plugin.id, before.current, read.value);
    if (calls.length === 0) return setStatus("Nothing changed.");
    setSaving(true);
    try {
      for (const call of calls) {
        await ctx.api.write("config.set", call);
        const key = call.key.split(".").slice(2).join(".");
        before.current = { ...before.current, [key]: call.value ?? undefined };
      }
    } catch (err) {
      if (err instanceof NetworkError) return;
      if (err instanceof ApiError && err.status !== 401) {
        form.current.showErrors(fieldErrors(plugin.id, err));
        setStatus("Not saved.");
      }
      return;
    } finally {
      setSaving(false);
    }
    before.current = structuredClone(read.value);
    saved();
    setStatus("saved");
  };

  return (
    <section aria-label={`Settings of ${plugin.id}`}>
      <div ref={box} />
      <div className="pt-tools">
        <Write primary disabled={saving} onClick={save}>
          Save
        </Write>
        <span className="px-muted" role="status">
          {status === "saved"
            ? "Saved. Restart the plugin to use the new settings."
            : status}
        </span>
        {status === "saved" && (
          <Write
            onClick={async () => {
              await restart();
              setStatus("");
            }}
          >
            Restart {plugin.id}
          </Write>
        )}
      </div>
    </section>
  );
}

type OAuthStatus = {
  state: "signed_out" | "pending" | "signed_in";
  client_id_set: boolean;
  user_id: string | null;
  url: string | null;
  error: string | null;
};

/** What the sign-in status says, in a line. */
function statusLine(s: OAuthStatus, clientId: string) {
  const why = s.error ? ` Last problem: ${s.error.replaceAll("_", " ")}.` : "";
  if (s.state === "pending") return "Waiting for you to finish in the browser…";
  if (s.state === "signed_in") {
    const as = s.user_id ? ` as ${s.user_id}` : "";
    return `Signed in${as}. The token refreshes automatically.${why}`;
  }
  return s.client_id_set
    ? `Not signed in.${why}`
    : `Not signed in. Set ${clientId} in Settings first.${why}`;
}

/** The browser sign-in: its address is a link too, as a pop-up may be blocked. */
function SignIn(props: Props & { seen: number; changed: () => void }) {
  const { plugin, ctx, seen, changed } = props;
  const { id } = plugin;
  const [status, setStatus] = useState<OAuthStatus | null>(null);
  const pending = status?.state === "pending";
  const read = async () => {
    const reply = await ctx.api
      .read("plugin.oauthStatus", { id })
      .catch(() => null);
    if (reply) setStatus(reply.result);
    return reply?.result as OAuthStatus | undefined;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a saved form may set the client id
  useEffect(() => void read(), [id, seen]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: while it is pending
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(async () => {
      const now = await read();
      if (!now || now.state === "pending") return;
      clearInterval(timer);
      if (now.state === "signed_in") {
        showToast(`Signed in to ${id}. The plugin restarts.`);
      }
      changed();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pending]);
  const signIn = async () => {
    const started = await ctx.run("plugin.oauthStart", { id });
    if (started) window.open(started.url, "_blank", "noopener,noreferrer");
    await read();
  };
  const signOut = async () => {
    const sure = await confirmDialog({
      title: `Sign out of ${id}?`,
      content: [
        `The stored tokens are deleted. ${id} restarts and fails until you sign in again.`,
      ],
      label: "Sign out",
    });
    if (!sure) return;
    const done = await ctx.run("plugin.oauthSignOut", { id });
    if (done === undefined) return;
    await read();
    changed();
  };
  return (
    <section aria-label={`Sign in of ${id}`}>
      <h3>Sign in</h3>
      <p className="px-muted" role="status" data-testid={`oauth-status-${id}`}>
        {status && statusLine(status, plugin.oauth?.client_id_config ?? "")}
      </p>
      <div className="pt-tools">
        <Write primary label={`Sign in ${id}`} onClick={signIn}>
          {status?.state === "signed_in" ? "Sign in again" : "Sign in"}
        </Write>
        {status?.state === "signed_in" && (
          <Write label={`Sign out ${id}`} onClick={signOut}>
            Sign out
          </Write>
        )}
        {pending && status.url && (
          <a
            href={status.url}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={`oauth-link-${id}`}
          >
            Open the sign-in page
          </a>
        )}
      </div>
    </section>
  );
}

type Listed = { name: string; present: boolean; backend: string };

function Secrets(props: Props) {
  const { plugin, ctx, refetch } = props;
  const loader = useTabLoader<Listed[]>(props, async () => {
    const reply = await ctx.api.read("secret.list");
    return { rev: reply.rev, result: reply.result.secrets };
  });
  return (
    <section aria-label={`Secrets of ${plugin.id}`}>
      <h3>Secrets</h3>
      <Loaded loader={loader}>
        {(listed) => (
          <ul className="pt-list">
            {secretRows(plugin.secrets ?? [], listed).map((row) => (
              <SecretRow
                key={row.name}
                label={row.label}
                secret={{ ...listed.find((s) => s.name === row.name), ...row }}
                ctx={ctx}
                required={row.required}
                usedBy={[plugin.id]}
                onChanged={() => Promise.all([loader.refetch(), refetch()])}
              />
            ))}
          </ul>
        )}
      </Loaded>
      {plugin.secrets
        ?.filter((s) => s.named)
        .map((s) => (
          <AddSecret
            key={s.name}
            base={s.name}
            taken={plugin.secrets?.map((t) => t.name) ?? []}
            ctx={ctx}
            onAdded={() => Promise.all([loader.refetch(), refetch()])}
          />
        ))}
    </section>
  );
}

/** Adds one more of a secret, under a name the user chooses. */
function AddSecret(props: {
  base: string;
  taken: string[];
  ctx: Props["ctx"];
  onAdded: () => unknown;
}) {
  const { base, taken, ctx, onAdded } = props;
  const [problem, setProblem] = useState("");
  const add = async (form: HTMLFormElement) => {
    const field = (name: string) =>
      form.elements.namedItem(name) as HTMLInputElement;
    const label = field("label").value.trim();
    const name = `${base}_${label}`;
    if (!/^[a-z][a-z0-9_]*$/.test(label) || name.length > 64) {
      return setProblem(
        "Use lowercase letters, digits and _, starting with a letter.",
      );
    }
    if (taken.includes(name)) {
      return setProblem(`${label} is already there. Press Replace on it.`);
    }
    if (field("value").value === "") return setProblem("Paste the value.");
    setProblem("");
    const args = { name, value: field("value").value };
    let done: unknown;
    try {
      done = await ctx.run("secret.set", args, { thing: `Secret ${name}` });
    } finally {
      field("value").value = "";
      args.value = "";
    }
    if (done === undefined) return;
    form.reset();
    await onAdded();
  };
  return (
    <form
      className="pt-entry"
      aria-label={`Add another ${base}`}
      onSubmit={(e) => {
        e.preventDefault();
        void add(e.currentTarget);
      }}
    >
      <input
        name="label"
        placeholder="name, such as work"
        autoComplete="off"
        aria-label={`Name of another ${base}`}
      />
      <input
        name="value"
        type="password"
        placeholder="value"
        autoComplete="off"
        aria-label={`Value of another ${base}`}
      />
      <button type="submit" data-px-write="" aria-label={`Add ${base}`}>
        Add
      </button>
      {problem && <span role="alert">{problem}</span>}
    </form>
  );
}
