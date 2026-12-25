import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { as, initiativeId, resetDemo, sql, userRow } from "../support/scry";
import { env } from "../support/env";

// Bad input gets a 4xx that says what's wrong, never a 500 or a bad row.

let bob: Awaited<ReturnType<typeof as>>;
let alice: Awaited<ReturnType<typeof as>>;
let mine: string;
const ok = { title: "Fine", summary: "Fine too" };
const nul = "a\u0000b";

beforeAll(async () => {
  await resetDemo();
  bob = await as("bob");
  alice = await as("alice");
  mine = await initiativeId("Pricing page experiments");
});

it("refuses characters Postgres can't store, wherever they come in", async () => {
  const sent = await Promise.all([
    bob.call("GET", "/initiatives?search=%00"),
    bob.call("GET", "/initiatives?tag=a%00b"),
    bob.call("POST", "/initiatives", { ...ok, title: nul }),
    bob.call("POST", "/initiatives", { ...ok, tags: [nul] }),
    bob.call("POST", `/initiatives/${mine}/comments`, { body: nul }),
    bob.call("POST", "/auth/pat", { name: nul }),
  ]);
  expect(sent.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400]);
  expect(JSON.stringify(sent[2]!.data.message)).toMatch(/character/);
});

describe("initiatives", () => {
  it.each([
    ["a blank title", { title: "  " }],
    ["a blank summary", { summary: "\n\t" }],
    ["a day that doesn't exist", { startDate: "2026-02-31" }],
    ["a year Postgres can't read", { startDate: "99999-01-01" }],
    ["a week instead of a day", { startDate: "2026-W05" }],
    ["a target before the start", { startDate: "2026-05-02", targetDate: "2026-05-01" }],
  ])("refuses %s", async (_, over) => {
    expect((await bob.call("POST", "/initiatives", { ...ok, ...over })).status).toBe(400);
    expect((await bob.call("PATCH", `/initiatives/${mine}`, over)).status).toBe(400);
  });

  it.each(["title", "summary", "status", "tier", "teamId", "contactPerson"])(
    "can't be left without a %s",
    async (field) => {
      expect((await bob.call("PATCH", `/initiatives/${mine}`, { [field]: null })).status).toBe(400);
    },
  );

  it("checks a new date against the one already there", async () => {
    await bob.call("PATCH", `/initiatives/${mine}`, {
      startDate: "2026-05-01",
      targetDate: "2026-06-01",
    });
    const early = await bob.call("PATCH", `/initiatives/${mine}`, { targetDate: "2026-04-01" });
    expect(early.status).toBe(400);
    expect(early.data.message).toMatch(/target date/i);
    const cleared = await bob.call("PATCH", `/initiatives/${mine}`, {
      startDate: null,
      targetDate: "2026-04-01",
    });
    expect(cleared.data).toMatchObject({ startDate: null, targetDate: "2026-04-01" });
  });

  it("can still be edited when its dates were already the wrong way round", async () => {
    await sql`update initiatives set start_date = '2026-05-02', target_date = '2026-05-01'
              where id = ${mine}`;
    const r = await bob.call("PATCH", `/initiatives/${mine}`, { tier: "strategic" });
    expect(r.status).toBe(200);
  });
});

it("refuses blank text and nulls elsewhere", async () => {
  const [team] = await sql`select id from teams where name = 'Growth'`;
  const user = await userRow("bob");
  const sent = await Promise.all([
    bob.call("POST", `/initiatives/${mine}/comments`, { body: "   " }),
    alice.call("POST", "/teams", { name: "  " }),
    alice.call("PATCH", `/teams/${team!.id}`, { name: "" }),
    alice.call("PATCH", `/teams/${team!.id}`, { name: null }),
    alice.call("PATCH", `/users/${user.id}`, { role: null }),
    alice.call("PATCH", `/users/${user.id}`, { teamId: randomUUID() }),
    alice.call("GET", "/admin/mcp/calls?userId=nope"),
  ]);
  expect(sent.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400, 400]);
  expect(sent[5]!.data.message).toBe("Team not found");
});

it("only follows teams and initiatives that exist", async () => {
  const follow = (targetType: string, targetValue: string) =>
    bob.call("POST", "/me/subscriptions", { targetType, targetValue });
  const sent = await Promise.all([
    follow("team", randomUUID()),
    follow("team", "nope"),
    follow("initiative", randomUUID()),
  ]);
  expect(sent.map((r) => r.status)).toEqual([400, 400, 400]);
  expect((await follow("initiative", mine)).status).toBe(201);
});

it("says whether it's ready for traffic, apart from whether it's running", async () => {
  expect((await fetch(`${env.apiUrl}/health`)).status).toBe(200);
  const ready = await fetch(`${env.apiUrl}/health/ready`);
  expect(ready.status).toBe(200);
  expect(await ready.json()).toMatchObject({ status: "ok", database: "ok" });
});
