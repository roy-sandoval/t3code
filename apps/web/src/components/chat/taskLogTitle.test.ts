import { expect, it } from "vite-plus/test";

import { taskLogTitle } from "./taskLogTitle";

it.each([
  [
    "I want to use a custom front-end for t3 code.\n\nRead: https://example.com/docs\n\nI want more.",
    "Use a custom front-end for t3 code",
  ],
  ["1. yes\n2. yes\n3. agents should be able to see it\n\nGo", "Agents should be able to see it"],
  [
    "1. i don't think so. \n2. Not yet\n\nThe task log is messy, should the model clean it up and add things as it goes?",
    "The task log is messy, should the model clean it up and add things as…",
  ],
  ["ok can you please fix the `width` bug in the sidebar", "Fix the width bug in the sidebar"],
  ["go", "Go"],
  [
    "> quoted\n\n```ts\nconst a = 1;\n```\nWhy does this fail on Safari?",
    "Why does this fail on Safari?",
  ],
  ["", ""],
])("names %j", (message, title) => {
  expect(taskLogTitle(message)).toBe(title);
});
