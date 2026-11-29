import { listUnrendered, markRendered } from "../events/index.js";

/**
 * @typedef {object} Renderer
 * @property {string} name
 * @property {(event: import("../events/index.js").EventRecord) => boolean} applies
 * @property {(events: import("../events/index.js").EventRecord[]) => Promise<void>} render
 *   Renders the events it applies to, in `seq` order. Must be idempotent per
 *   state.md section 3: an entry line already among the last 20 entries of
 *   its target is skipped.
 *
 * @typedef {object} RenderRunnerOptions
 * @property {import("../store/state/index.js").StateDb} state
 * @property {Renderer[]} [renderers]
 * @property {number} [batchSize] Events read per pass; default 500.
 */

/**
 * Runs the renderers over events with `rendered = 0` in `seq` order, then
 * sets `rendered = 1` on them (state.md section 3, step 4 and crash
 * recovery). Runs are serialised; a renderer that throws leaves its batch
 * unrendered for the next run.
 * @param {RenderRunnerOptions} options
 */
export function createRenderRunner(options) {
  const { state } = options;
  const batchSize = options.batchSize ?? 500;
  /** @type {Renderer[]} */
  const renderers = [...(options.renderers ?? [])];
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();

  async function runOnce() {
    let rendered = 0;
    let afterSeq = 0;
    for (;;) {
      // Read inside the write queue so no open transaction's rows are seen.
      const events = await state.enqueueWrite((step) =>
        listUnrendered(step.db, { limit: batchSize, afterSeq }),
      );
      if (events.length === 0) break;
      for (const renderer of renderers) {
        const mine = events.filter((e) => renderer.applies(e));
        if (mine.length > 0) await renderer.render(mine);
      }
      await state.writeTransaction((tx) =>
        markRendered(
          tx.db,
          events.map((e) => e.seq),
        ),
      );
      rendered += events.length;
      afterSeq = events[events.length - 1].seq;
    }
    return { rendered };
  }

  return {
    /** @param {Renderer} renderer */
    register(renderer) {
      renderers.push(renderer);
    },
    /**
     * Renders every unrendered event.
     * @returns {Promise<{ rendered: number }>}
     */
    run() {
      const result = tail.then(runOnce);
      tail = result.catch(() => {});
      return result;
    },
  };
}
