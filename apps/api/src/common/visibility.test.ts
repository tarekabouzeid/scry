import { describe, expect, it } from "vitest";
import { canSee, type Viewer } from "./visibility";

const row = { restricted: true, teamId: "t1", submittedBy: "sam", contactPerson: "cat" };
const viewer = (v: Partial<Viewer>): Viewer => ({ id: "x", role: "member", teamId: "t2", ...v });

describe("canSee", () => {
  it.each([
    ["the owning team", { teamId: "t1" }],
    ["its submitter, wherever they are now", { id: "sam" }],
    ["its contact", { id: "cat", teamId: null }],
    ["an admin", { role: "admin" as const, teamId: null }],
  ])("lets %s in", (_, v) => expect(canSee(viewer(v), row)).toBe(true));

  it("keeps everyone else out", () => {
    expect(canSee(viewer({}), row)).toBe(false);
    expect(canSee(viewer({ teamId: null }), row)).toBe(false);
  });

  it("shows unrestricted work to anyone", () => {
    expect(canSee(viewer({ teamId: null }), { ...row, restricted: false })).toBe(true);
  });
});
