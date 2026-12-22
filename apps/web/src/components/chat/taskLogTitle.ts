const MAX_LENGTH = 72;
// Shorter sentences are mostly answers ("1. yes") or asides ("Go"), so a fuller one is preferred.
const MIN_WORDS = 5;

const LEAD_IN =
  /^(?:(?:hey|hi|hello|ok|okay|so|also|and|please|pls|now)\b[,!]?\s+|(?:can|could|would|will) (?:you|we)\s+(?:please\s+)?|i(?:'d| would) like (?:you )?to\s+|i (?:want|need) (?:you )?to\s+|let'?s\s+)/iu;

function plainLines(message: string): string[] {
  return message
    .replace(/```[\s\S]*?(?:```|$)/gu, "\n")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .split("\n")
    .filter((line) => !/^\s*>/u.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+/u, "")
        .replace(/https?:\/\/\S+/gu, "")
        .replace(/\*\*|__|`/gu, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter((line) => line !== "");
}

/** A one-line name for a message: its first full sentence, without the lead-in, cut to length. */
export function taskLogTitle(message: string): string {
  const lines = plainLines(message);
  const sentences = lines.flatMap((line) => line.split(/(?<=\p{L}[.!?])\s+/u));
  let title =
    sentences.find((sentence) => sentence.split(" ").length >= MIN_WORDS) ?? lines.join(" ");
  for (let rest = title.replace(LEAD_IN, ""); rest !== title; rest = title.replace(LEAD_IN, "")) {
    title = rest;
  }
  title = title.replace(/[.:]+$/u, "");
  title = title.slice(0, 1).toUpperCase() + title.slice(1);
  if (title.length <= MAX_LENGTH) return title;
  const cut = title.slice(0, MAX_LENGTH);
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX_LENGTH / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/u, "")}…`;
}
