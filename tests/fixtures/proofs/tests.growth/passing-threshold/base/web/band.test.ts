import { expect, test } from "bun:test";
import { band } from "./band";

test.each([[99, "low"]])("puts %d in the %s band", (amount, expected) => {
  expect(band(amount)).toBe(expected);
});
