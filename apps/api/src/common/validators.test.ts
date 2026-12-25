import { describe, expect, it } from "vitest";
import { isDay } from "./validators";

describe("isDay", () => {
  it.each(["2026-02-28", "2024-02-29", "2026-01-31T10:00:00Z", "0001-01-01"])("takes %s", (v) =>
    expect(isDay(v)).toBe(true),
  );
  it.each([
    "2026-02-31",
    "2025-02-29",
    "99999-01-01",
    "0000-01-01",
    "2026-W05",
    "2026",
    "",
    5,
    null,
  ])("refuses %s", (v) => expect(isDay(v)).toBe(false));
});
