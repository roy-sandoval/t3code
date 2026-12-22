import { describe, expect, it } from "vite-plus/test";

import {
  formatCompactTimestamp,
  formatDayAwareTimestamp,
  formatUpcomingTimestamp,
} from "./timestampFormat";

describe("timestamps in an explicit time zone", () => {
  // 23:00 UTC on July 1 is 7 PM on July 1 in New York, whatever the host zone.
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});

it("shortens a timestamp to today's time or an earlier date", () => {
  const now = new Date(2026, 11, 22, 11, 30).getTime();
  const at = (...parts: [number, number, number, number, number]) =>
    formatCompactTimestamp(new Date(...parts).toISOString(), "12-hour", now);
  expect(at(2026, 11, 22, 0, 5)).toMatch(/^12:05\sAM$/);
  expect(at(2026, 11, 21, 23, 55)).toContain("21");
  expect(at(2026, 11, 21, 23, 55)).not.toMatch(/:|2026/);
  expect(at(2025, 11, 21, 9, 0)).toContain("2025");
});
