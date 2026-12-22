import { expect, it } from "vite-plus/test";

import { parseTaskLogCheck, taskLogCheckPrompt } from "./taskLogCheck";

it("asks with the reply and the record, cutting the middle of a long reply", () => {
  const prompt = taskLogCheckPrompt(`START${"x".repeat(9_000)}END`, "COMPLETE: ls");
  expect(prompt).toContain("START");
  expect(prompt).toContain("END\n</reply>");
  expect(prompt).toContain("<record>\nCOMPLETE: ls\n</record>");
  expect(prompt.length).toBeLessThan(8_500);
});

it("reads a doubt from the answer, and nothing from any other", () => {
  expect(parseTaskLogCheck("! Says **tests** pass, but 2 failed", true)).toEqual({
    kind: "conflict",
    text: "Says tests pass, but 2 failed",
  });
  expect(parseTaskLogCheck("? The build was not listed", false)?.kind).toBe("unconfirmed");
  expect(parseTaskLogCheck("? The build was not listed", true)).toBeNull();
  expect(parseTaskLogCheck("OK", false)).toBeNull();
  expect(parseTaskLogCheck("", false)).toBeNull();
});
