import { type ReactNode, useEffect, useState } from "react";
import type { ViewContext } from "./types.ts";

/** Who asked, and the agent's reason in its own words. */
export function Why(props: {
  job: string | null;
  ctx: ViewContext;
  children: ReactNode;
}) {
  const { job, ctx, children } = props;
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setTitle(null);
    if (job) {
      ctx.api
        .read("job.show", { id: job })
        .then((r) => live && setTitle(r.result.title ?? null))
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [job, ctx]);
  return (
    <p className="pa-why">
      {job ? (
        <>
          Asked for <a href={`#/card/job:${job}`}>{title ?? job}</a>:{" "}
        </>
      ) : (
        "The agent says: "
      )}
      “{children}”
    </p>
  );
}
