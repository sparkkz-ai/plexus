import { interfaceTests } from "./interfaces.js";

interfaceTests(
  "good-host",
  Array.from({ length: 11 }, (_, i) => `H${i + 1}`),
);
