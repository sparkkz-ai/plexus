import { listUnrendered, markRendered } from "../events/index.js";

/**
 * @typedef {object} Renderer
 * @property {string} name
 * @property {(event: import("../events/index.js").EventRecord) => boolean} applies
 * @property {(events: import("../events/index.js").EventRecord[]) => Promise<void | { held?: number[] }>} render
 *   Renders the events it applies to, in `seq` order. Must be idempotent per
 *   state.md section 3: an entry line already among the last 20 entries of
 *   its target is skipped. `held` lists the seqs it could not render because
 *   their target file is invalid (documents.md section 7).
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
 *
 * Events a renderer holds stay at `rendered = 0`; every other event of the
 * batch is marked rendered. The runner remembers which renderers still owe
 * each held event, and a later run offers it only to those, so the others do
 * not render it twice. After a restart that memory is empty and every
 * renderer gets the event again under the crash-recovery rule.
 * @param {RenderRunnerOptions} options
 */
export function createRenderRunner(options) {
  const { state } = options;
  const batchSize = options.batchSize ?? 500;
  /** @type {Renderer[]} */
  const renderers = [...(options.renderers ?? [])];
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();
  /** @type {Map<number, Set<string>>} Held seq to the renderers that owe it. */
  const owed = new Map();

  async function runOnce() {
    let rendered = 0;
    let afterSeq = 0;
    for (;;) {
      // Read inside the write queue so no open transaction's rows are seen.
      const events = await state.enqueueWrite((step) =>
        listUnrendered(step.db, { limit: batchSize, afterSeq }),
      );
      if (events.length === 0) break;
      /** @type {Map<number, Set<string>>} */
      const holders = new Map();
      for (const renderer of renderers) {
        const mine = events.filter(
          (e) =>
            renderer.applies(e) &&
            (owed.get(e.seq)?.has(renderer.name) ?? true),
        );
        if (mine.length === 0) continue;
        const result = /** @type {{ held?: number[] } | undefined} */ (
          await renderer.render(mine)
        );
        const held = result?.held ?? [];
        for (const seq of held) {
          const set = holders.get(seq) ?? new Set();
          set.add(renderer.name);
          holders.set(seq, set);
        }
      }
      for (const e of events) {
        const set = holders.get(e.seq);
        if (set) owed.set(e.seq, set);
        else owed.delete(e.seq);
      }
      const done = events.filter((e) => !holders.has(e.seq)).map((e) => e.seq);
      if (done.length > 0) {
        await state.writeTransaction((tx) => markRendered(tx.db, done));
      }
      rendered += done.length;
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
