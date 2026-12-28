// The secrets the plugins that are on use, and the token and sign-out
// controls. No secret or token value is ever shown.

import {
  ApiError,
  stayOnSignOut,
} from "../../../plexus/src/dashboard/shell/assets/api.js";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { errorText } from "../../../plexus/src/dashboard/shell/assets/errors.js";
import { showSignedOut } from "../../../plexus/src/dashboard/shell/assets/signed-out.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Loaded } from "../loader.tsx";
import {
  Panel,
  SecretRow,
  Setting,
  type TabProps,
  useTabLoader,
  Write,
} from "./parts.tsx";
import type { Plugin } from "./plugins.tsx";

type Secret = {
  name: string;
  declared_by: string[];
  present: boolean;
  backend: string;
};
type Data = { secrets: Secret[]; plugins: Plugin[] };

/** Runs a command that signs this browser out, then says so. */
async function signOutBy(
  { ctx }: TabProps,
  name: string,
  args: Record<string, unknown>,
) {
  // A 401 from other requests meanwhile does not leave the page.
  stayOnSignOut(true);
  try {
    await ctx.api.write(name, args);
  } catch (err) {
    stayOnSignOut(false);
    if (err instanceof ApiError && err.status !== 401) {
      showToast(errorText(err), { error: true });
    }
    return;
  }
  showSignedOut();
}

function Tokens(props: TabProps) {
  const confirmed = async (
    title: string,
    text: string,
    label: string,
    run: () => Promise<unknown>,
  ) => {
    if (await confirmDialog({ title, content: [text], label })) await run();
  };
  return (
    <Panel title="Tokens and sign-in">
      <Setting
        id="pt-rotate-agent"
        label="Agent token"
        help="What sessions you started by hand use to reach Plexus."
      >
        <Write
          onClick={() =>
            confirmed(
              "Rotate agent token",
              "Sessions you started by hand need a new token (plexus session register). Sessions that Plexus started keep theirs.",
              "Rotate",
              async () => {
                const args = { credential: "agent" };
                if (await props.ctx.run("auth.rotate", args)) {
                  showToast("Agent token rotated.");
                }
              },
            )
          }
        >
          Rotate agent token
        </Write>
      </Setting>
      <Setting
        id="pt-rotate-user"
        label="User token"
        help="What this dashboard and the tray app use."
      >
        <Write
          onClick={() =>
            confirmed(
              "Rotate user token",
              "This signs out every browser, including this one. The tray app reads the new token from the secret store.",
              "Rotate",
              () => signOutBy(props, "auth.rotate", { credential: "user" }),
            )
          }
        >
          Rotate user token
        </Write>
      </Setting>
      <Setting id="pt-sign-out" label="Browsers">
        <Write onClick={() => signOutBy(props, "auth.signOut", {})}>
          Sign out this browser
        </Write>
        <Write
          onClick={() =>
            confirmed(
              "Sign out all browsers",
              "Sign out every browser?",
              "Sign out",
              () => signOutBy(props, "auth.signOut", { all: true }),
            )
          }
        >
          Sign out all browsers
        </Write>
      </Setting>
    </Panel>
  );
}

export function Credentials(props: TabProps) {
  const { ctx } = props;
  const loader = useTabLoader<Data>(
    props,
    async () => {
      const [secrets, plugins] = await Promise.all([
        ctx.api.read("secret.list"),
        ctx.api
          .read("plugin.list")
          .then((r) => r.result.plugins)
          .catch(() => []),
      ]);
      return {
        rev: secrets.rev,
        result: { secrets: secrets.result.secrets, plugins },
      };
    },
    /^plugin\.state$/,
  );
  return (
    <>
      <Loaded loader={loader}>
        {({ secrets, plugins }) => {
          const off = new Set(
            plugins.filter((p) => p.state === "disabled").map((p) => p.id),
          );
          const required = (s: Secret) => {
            const by = plugins.filter((p) => s.declared_by.includes(p.id));
            return (
              by.length === 0 ||
              by.some((p) =>
                p.secrets?.some((d) => d.name === s.name && d.required),
              )
            );
          };
          // One a plugin that is off left behind can still be removed.
          const shown = secrets.filter(
            (s) => s.present || !s.declared_by.every((id) => off.has(id)),
          );
          return (
            <Panel
              title="Secrets"
              note="Kept in this computer's own secret store. A value is never shown again once it is saved."
            >
              {shown.length === 0 ? (
                <p className="px-muted">No plugin that is on needs a secret.</p>
              ) : (
                <ul className="pt-list">
                  {shown.map((s) => (
                    <SecretRow
                      key={s.name}
                      secret={s}
                      ctx={ctx}
                      required={required(s)}
                      usedBy={s.declared_by}
                      showUse
                      onChanged={loader.refetch}
                    />
                  ))}
                </ul>
              )}
            </Panel>
          );
        }}
      </Loaded>
      <Tokens {...props} />
    </>
  );
}
