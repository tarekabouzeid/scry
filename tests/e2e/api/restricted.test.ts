import { beforeAll, describe, expect, it } from "vitest";
import { as, connectDemoLlm, initiativeId, resetDemo, sql, waitFor } from "../support/scry";

// A restricted initiative is for its own team, its owners and admins. Every
// other way of reading the register has to act as if it weren't there.

type Client = Awaited<ReturnType<typeof as>>;
let alice: Client;
let bob: Client; // Growth: owns it
let dan: Client; // Payments: must not learn about it
let secret: string;
const TITLE = "Zanzibar acquisition talks";
const body = {
  title: TITLE,
  summary: "Quiet talks to acquire Zanzibar, a churn analytics vendor.",
  tags: ["zanzibar", "growth"],
  status: "planned",
  startDate: "2026-01-01",
  targetDate: "2027-12-01",
  restricted: true,
};

beforeAll(async () => {
  await resetDemo();
  await connectDemoLlm();
  [alice, bob, dan] = await Promise.all([as("alice"), as("bob"), as("dan")]);
  await dan.call("POST", "/me/subscriptions", {
    targetType: "team",
    targetValue: bob.user.team_id,
  });
  const made = await bob.call("POST", "/initiatives", body);
  expect(made.status).toBe(201);
  expect(made.data.restricted).toBe(true);
  secret = made.data.id;
  await waitFor(async () => {
    const [row] = await sql`select embedding_key as k, tldr from initiatives where id = ${secret}`;
    return !!row!.k && !!row!.tldr;
  }, "it to be indexed");
}, 60_000);

const everywhere = () => [
  "/initiatives?limit=200",
  "/initiatives?limit=200&sort=title",
  `/initiatives?search=zanzibar`,
  `/initiatives?teamId=${bob.user.team_id}&limit=200`,
  "/initiatives?from=2026-01-01&to=2028-01-01&limit=200",
  `/initiatives/lookup?ids=${secret}`,
  "/initiatives/tags",
  `/search?q=${encodeURIComponent(body.summary)}`,
  `/search/similar?q=${encodeURIComponent(body.summary)}`,
  `/search/stream?q=${encodeURIComponent(body.summary)}`,
  "/graph/overview",
  `/graph/teams/${bob.user.team_id}`,
  `/graph/neighbourhood?teamId=${bob.user.team_id}`,
  `/edges?initiativeIds=${secret}`,
  "/overlaps?limit=500",
  `/overlaps?initiativeIds=${secret}`,
  "/reports/brief?days=30",
  "/reports/brief?days=0",
  "/me/notifications",
];

describe("someone on another team", () => {
  it("doesn't find it anywhere", async () => {
    for (const path of everywhere()) {
      const r = await dan.call("GET", path);
      expect(r.status, path).toBe(200);
      const text = JSON.stringify(r.data).toLowerCase();
      expect(text, path).not.toContain("zanzibar");
      expect(text, path).not.toContain(secret);
    }
  });

  it("isn't told when it changes, though they follow the team", async () => {
    const hold = { status: "on_hold", holdReason: "Waiting on legal" };
    expect((await bob.call("PATCH", `/initiatives/${secret}`, hold)).status).toBe(200);
    const told = await sql`select u.email from notifications n join users u on u.id = n.user_id
                           where n.initiative_id = ${secret}`;
    expect(told.map((r) => r.email)).not.toContain("dan@example.com");
  });

  it("isn't counted on the map", async () => {
    const { data } = await dan.call("GET", "/graph/overview");
    const [open] = await sql`select count(*)::int as n from initiatives
      where team_id = ${bob.user.team_id!} and merged_into_id is null and not restricted`;
    expect(data.teams.find((t: any) => t.id === bob.user.team_id).total).toBe(open!.n);
  });

  it("gets 'not found' for it by id, reading or writing", async () => {
    const at = `/initiatives/${secret}`;
    const other = await initiativeId("Event-driven payments ledger");
    const edge = { fromInitiativeId: other, toInitiativeId: secret, type: "related" };
    const all = await Promise.all([
      dan.call("GET", at),
      dan.call("GET", `${at}/activity`),
      dan.call("GET", `${at}/comments`),
      dan.call("GET", `${at}/signals`),
      dan.call("GET", `${at}/edges`),
      dan.call("GET", `${at}/merge-requests`),
      dan.call("GET", `/graph/neighbourhood?initiativeId=${secret}`),
      dan.call("POST", `${at}/comments`, { body: "hi" }),
      dan.call("POST", `${at}/signals`, { note: "need it" }),
      dan.call("POST", `/initiatives/${other}/merge`, { intoId: secret }),
      dan.call("POST", "/edges", edge),
      dan.call("PATCH", at, { title: "x" }),
      dan.call("DELETE", at),
    ]);
    expect(all.map((r) => r.status)).toEqual(all.map(() => 404));
    const follow = { targetType: "initiative", targetValue: secret };
    expect((await dan.call("POST", "/me/subscriptions", follow)).status).toBe(400);
    const tag = { targetType: "tag", targetValue: "zanzibar" };
    expect((await dan.call("POST", "/me/subscriptions", tag)).status).toBe(400);
  });

  it("isn't counted, and can't tell from the totals", async () => {
    for (const groupBy of ["team", "status"]) {
      const path = `/initiatives/counts?groupBy=${groupBy}`;
      const total = async (who: Client) =>
        (await who.call("GET", path)).data.reduce((n: number, r: any) => n + r.count, 0);
      expect(await total(dan)).toBe((await total(bob)) - 1);
    }
  });

  it("isn't told by Ask Scry", async () => {
    const chat = (await dan.call("POST", "/chat/sessions")).data.id;
    const r = await dan.call("POST", `/chat/sessions/${chat}/messages`, {
      content: `Is anyone working on this? ${body.summary}`,
    });
    expect(r.status).toBe(201);
    expect(JSON.stringify(r.data)).not.toContain(secret);
    expect(JSON.stringify(r.data.candidates)).not.toContain(TITLE);
  });

  it("isn't told by an AI tool", async () => {
    await alice.call("PUT", "/admin/mcp", { enabled: true });
    const token = (await dan.call("POST", "/auth/pat", { name: "tool" })).data.token;
    const { env } = await import("../support/env");
    const call = async (name: string, args: object) => {
      const res = await fetch(`${env.apiUrl}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return JSON.stringify((await res.json()).result);
    };
    for (const [name, args] of [
      ["search_initiatives", { query: body.summary }],
      ["check_idea", { description: body.summary }],
      ["list_initiatives", { limit: 50, text: "zanzibar" }],
      ["portfolio_brief", { days: 30 }],
    ] as const) {
      expect((await call(name, args)).toLowerCase(), name).not.toContain("zanzibar");
    }
    expect(await call("get_initiative", { id: secret })).toContain('"isError":true');
  });
});

describe("its own team and admins", () => {
  it("see it where they'd look for it", async () => {
    for (const who of [bob, alice]) {
      expect((await who.call("GET", `/initiatives/${secret}`)).data.title).toBe(TITLE);
      for (const path of ["/initiatives?search=zanzibar", `/search?q=${body.summary}`]) {
        expect(JSON.stringify((await who.call("GET", path)).data)).toContain(TITLE);
      }
    }
  });

  it("don't see it in views everyone shares", async () => {
    for (const path of ["/reports/brief?days=30", `/graph/teams/${bob.user.team_id}`]) {
      expect(JSON.stringify((await alice.call("GET", path)).data)).not.toContain(TITLE);
    }
  });

  it("can't connect it to another team's work", async () => {
    const other = await initiativeId("Event-driven payments ledger");
    const r = await bob.call("POST", "/edges", {
      fromInitiativeId: secret,
      toInitiativeId: other,
      type: "related",
    });
    expect(r.status).toBe(400);
    expect(r.data.message).toMatch(/restricted/);
  });
});

describe("changing it", () => {
  it("can't be hidden once other teams' work is connected to it", async () => {
    const [linked] =
      await sql`select i.id from edges e join initiatives i on i.id = e.to_initiative_id
                               where i.merged_into_id is null limit 1`;
    const r = await alice.call("PATCH", `/initiatives/${linked!.id}`, { restricted: true });
    expect(r.status).toBe(409);
    expect(r.data.message).toMatch(/other teams/i);
  });

  it("clears open duplicate flags when hidden, and takes part again when shown", async () => {
    const id = (
      await bob.call("POST", "/initiatives", { title: "Quiet work", summary: "Something small." })
    ).data.id;
    const other = await initiativeId("Event-driven payments ledger");
    const [a, b] = [id, other].sort();
    await sql`insert into initiative_overlaps (initiative_a_id, initiative_b_id, score)
              values (${a!}, ${b!}, 0.9) on conflict do nothing`;
    const hide = await bob.call("PATCH", `/initiatives/${id}`, { restricted: true });
    expect(hide.status).toBe(200);
    expect(
      await sql`select 1 from initiative_overlaps where ${id} in (initiative_a_id, initiative_b_id)`,
    ).toHaveLength(0);
    expect((await dan.call("GET", `/initiatives/${id}`)).status).toBe(404);
    // Dan was told when it was created or changed; that goes quiet too.
    expect(JSON.stringify((await dan.call("GET", "/me/notifications")).data)).not.toContain(
      "Quiet work",
    );
    await bob.call("PATCH", `/initiatives/${id}`, { restricted: false });
    expect((await dan.call("GET", `/initiatives/${id}`)).status).toBe(200);
  });

  it("stays with the owning team's admins and owners to decide", async () => {
    const id = await initiativeId("Pricing page experiments");
    expect((await dan.call("PATCH", `/initiatives/${id}`, { restricted: true })).status).toBe(403);
    expect((await bob.call("PATCH", `/initiatives/${id}`, { restricted: null })).status).toBe(400);
  });
});
