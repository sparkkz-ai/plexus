// Opening a job's popup ready to ask about it. The board and the popup are
// built apart, so what one leaves for the other is kept here.

let asking = "";

/**
 * Opens a job's popup with the cursor in its question box.
 * @param {string} job
 */
export function openAsk(job) {
  asking = job;
  location.hash = `#/card/job:${job}`;
}

/**
 * Whether the popup of `job` was opened to ask; true once.
 * @param {string} job
 */
export function takeAsk(job) {
  const mine = asking === job;
  asking = "";
  return mine;
}
