// An inbox item's popup: what came in, and what to do with it.

import { isPullRequest } from "../../../plexus/src/dashboard/shell/assets/board/start.js";
import { safeUrl } from "../../../plexus/src/dashboard/shell/assets/card/links.js";
import { itemActions } from "../../../plexus/src/dashboard/shell/assets/inbox.js";
import {
  clockText,
  timeText,
} from "../../../plexus/src/dashboard/shell/assets/time.js";
import { Loaded, type Loader, useLoader } from "../loader.tsx";
import type { ViewContext } from "../types.ts";

export type InboxItem = Parameters<ReturnType<typeof itemActions>["accept"]>[0];

const Time = ({ iso, text }: { iso: string; text: string }) => (
  <time dateTime={iso} title={iso}>
    {text}
  </time>
);

const Button = (props: {
  label: string;
  title?: string;
  primary?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    className={props.primary ? "px-primary" : undefined}
    title={props.title}
    data-px-write=""
    onClick={props.onClick}
  >
    {props.label}
  </button>
);

function Item(props: {
  item: InboxItem;
  ctx: ViewContext;
  refetch: () => Promise<void>;
}) {
  const { item, ctx, refetch } = props;
  const actions = itemActions(ctx, () => void refetch());
  const [ref] = item.refs;
  const url = safeUrl(item.url);
  const review = isPullRequest(item);
  const boxTitle = `px-external-${item.id}`;
  return (
    <>
      <p className="px-muted px-item-meta">
        {item.source} ·{" "}
        {ref && url ? (
          <a
            className="px-ref"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {ref.id} ↗
          </a>
        ) : (
          ref && <span className="px-ref">{ref.id}</span>
        )}{" "}
        · {item.status} ·{" "}
        <Time iso={item.received} text={timeText(item.received)} />
      </p>
      <div className="px-row-actions">
        {item.status === "new" && (
          <>
            {review && (
              <Button
                label="Start review"
                primary
                onClick={() => void actions.startReview(item)}
              />
            )}
            <Button
              label="Create job…"
              title="Make a new job from this item"
              primary={!review}
              onClick={() => actions.accept(item)}
            />
            <Button
              label="Link to job…"
              title="Add this item to an existing job"
              onClick={() => actions.linkToJob(item)}
            />
            <Button
              label="Dismiss"
              onClick={() => void actions.dismiss(item)}
            />
            <Button
              label="Ask orchestrator…"
              onClick={() => actions.ask(item)}
            />
          </>
        )}
        {item.status === "dismissed" && (
          <Button
            label="Bring back"
            onClick={() => void actions.restore(item)}
          />
        )}
        {item.status === "accepted" && item.job && (
          <a href={`#/card/job:${item.job}`}>Open job</a>
        )}
      </div>
      {item.status === "new" && (
        <p className="px-muted px-helper" data-testid="inbox-help">
          Create job… makes a new job from this item. Link to job… adds it to an
          existing job.
        </p>
      )}
      <section
        className="px-external"
        data-testid="external"
        aria-labelledby={boxTitle}
      >
        <h3 id={boxTitle}>External content from {item.source}</h3>
        {item.summary && <p>{item.summary}</p>}
        {item.body && <div className="px-external-body">{item.body}</div>}
      </section>
      {item.events.length > 0 && (
        <section aria-label="Events">
          <h3>Events</h3>
          <ul className="px-events">
            {item.events.map((e) => (
              <li key={`${e.at} ${e.text}`}>
                <Time iso={e.at} text={clockText(e.at)} /> {e.text}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function ItemPopup(props: {
  id: string;
  ctx: ViewContext;
  loader: Loader<InboxItem>;
}) {
  const loader = useLoader(props.loader);
  const item = loader.phase === "ready" ? loader.data : null;
  const url = item && safeUrl(item.url);
  return (
    <>
      <h2 id="px-popup-title">
        {url ? (
          <a
            className="px-title-link"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {item.title}
          </a>
        ) : (
          (item?.title ?? `inbox:${props.id}`)
        )}
      </h2>
      <div>
        <Loaded loader={loader}>
          {(shown) => (
            <Item item={shown} ctx={props.ctx} refetch={loader.refetch} />
          )}
        </Loaded>
      </div>
    </>
  );
}
