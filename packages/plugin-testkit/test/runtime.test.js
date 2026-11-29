import { interfaceTests } from "./interfaces.js";

interfaceTests(
  "good-runtime",
  Array.from({ length: 8 }, (_, i) => `R${i + 1}`),
);
