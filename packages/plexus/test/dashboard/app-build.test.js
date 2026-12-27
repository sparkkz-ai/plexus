// The committed files of the React screens match their source.

import assert from "node:assert/strict";
import test from "node:test";
import { staleFiles } from "../../../dashboard/build.mjs";

test("iter:APPROVALS-2 shell/assets/app is what packages/dashboard builds (npm run build -w packages/dashboard)", async () => {
  assert.deepEqual(await staleFiles(), []);
});
