import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  as,
  connectDemoLlm,
  initiativeId,
  resetDemo,
  sql,
  userRow,
  waitFor,
} from "../support/scry";
import { env } from "../support/env";

// Things that must not lose or duplicate what people wrote.

describe("an AI outage", () => {
  // The demo LLM behind a switch: while it's off, every call fails.
  let down = false;
  let proxy: Server;

  beforeAll(async () => {
    await resetDemo();
    proxy = createServer(async (req, res) => {
      if (down) return void res.writeHead(400).end('{"error":{"message":"down"}}');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const upstream = await fetch(new URL(req.url!, env.llmUrl), {
        method: req.method,
        headers: { "content-type": "application/json" },
        body: req.method === "GET" ? undefined : Buffer.concat(chunks),
      });
      res.writeHead(upstream.status, { "content-type": "application/json" });
      res.end(await upstream.text());
    }).listen(0);
    const { port } = proxy.address() as { port: number };
    await connectDemoLlm(`http://localhost:${port}/v1`);
    await waitFor(async () => {
      const [row] = await sql`select count(*)::int as n from initiatives
                              where tldr is null and merged_into_id is null`;
      return row!.n === 0;
    }, "every TL;DR");
  });
  afterAll(() => proxy.close());

  it("doesn't leave an edit out of search, or its TL;DR out of date", async () => {
    const dan = await as("dan");
    const id = await initiativeId("Event-driven payments ledger");
    const read = async () =>
      (
        await sql`select embedding::text as v, embedding_key as key, tldr_source as src
                 from initiatives where id = ${id}`
      )[0]!;
    const before = await read();

    down = true;
    const edit = await dan.call("PATCH", `/initiatives/${id}`, {
      summary: "Rebuild settlement as an append-only stream of events.",
    });
    expect(edit.status).toBe(200);
    // Long enough for the first try to fail (TL;DRs wait 2 s before starting).
    await new Promise((r) => setTimeout(r, 4000));
    // It says so rather than matching on the old text.
    expect((await read()).key).toBeNull();
    expect((await dan.call("GET", `/initiatives/${id}`)).data.embeddingReady).toBe(false);

    down = false;
    await waitFor(
      async () => {
        const now = await read();
        return now.key === before.key && now.v !== before.v && now.src !== before.src;
      },
      "the edit to be indexed and summarised after the outage",
      40_000,
    );
  }, 60_000);
});

describe("merging teams", () => {
  beforeAll(resetDemo);

  it("keeps what the merged team asked for, and who was waiting to join it", async () => {
    const alice = await as("alice");
    const [from, into, other] = await Promise.all(
      ["Growth", "Data & ML", "Payments Platform"].map(
        async (n) => (await sql`select id from teams where name = ${n}`)[0]!.id as string,
      ),
    );
    const bob = await userRow("bob");
    const carol = await userRow("carol");
    const [wanted] = await sql`select id from initiatives where team_id = ${other!} limit 1`;
    const [theirs] = await sql`select id from initiatives where team_id = ${into!} limit 1`;
    await sql`delete from initiative_signals`;
    await sql`insert into initiative_signals (initiative_id, user_id, team_id, note, confirmed_at)
      values (${wanted!.id}, ${bob.id}, ${from!}, 'need it', '2026-01-02'),
             (${theirs!.id}, ${bob.id}, ${from!}, 'theirs', now())`;
    await sql`delete from team_join_requests`;
    await sql`insert into team_join_requests (user_id, team_id) values (${carol.id}, ${from!})`;

    expect((await alice.call("POST", `/teams/${from}/merge`, { intoTeamId: into })).status).toBe(
      201,
    );
    const signals = await sql`select team_id, note, confirmed_at from initiative_signals`;
    // Asking for your own team's work isn't demand, so that one goes.
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ team_id: into, note: "need it" });
    expect(signals[0]!.confirmed_at.toISOString()).toMatch(/^2026-01-02/);
    const waiting = await sql`select team_id, status from team_join_requests`;
    expect(waiting).toEqual([{ team_id: into, status: "pending" }]);
  });
});

describe("merging initiatives", () => {
  beforeAll(resetDemo);

  it("keeps when each team last confirmed it needs the work", async () => {
    const alice = await as("alice");
    const [pair] = await sql`select initiative_a_id as a, initiative_b_id as b
                             from initiative_overlaps where status = 'open' limit 1`;
    const sam = await userRow("sam");
    const lena = await userRow("lena");
    const signal = (initiative: string, user: typeof sam, confirmed: string) =>
      sql`insert into initiative_signals (initiative_id, user_id, team_id, note, confirmed_at)
          values (${initiative}, ${user.id}, ${user.team_id!}, 'x', ${confirmed})`;
    await sql`delete from initiative_signals`;
    await signal(pair!.a, lena, "2026-02-01");
    // Asked for both: the later confirmation counts.
    await sql`update users set team_id = (select id from teams where name = 'Payments Platform')
              where id = ${sam.id}`;
    const samNow = await userRow("sam");
    await signal(pair!.a, samNow, "2026-03-01");
    await signal(pair!.b, samNow, "2026-01-01");

    const merged = await alice.call("POST", `/initiatives/${pair!.a}/merge`, { intoId: pair!.b });
    expect(merged.data.outcome).toBe("merged");
    const rows = await sql`select user_id, confirmed_at::date::text as day from initiative_signals
                           where initiative_id = ${pair!.b}`;
    const day = (id: string) => rows.find((r) => r.user_id === id)?.day;
    expect([day(lena.id), day(sam.id)]).toEqual(["2026-02-01", "2026-03-01"]);
  });
});

describe("doing the same thing twice at once", () => {
  beforeAll(resetDemo);
  const statuses = (all: { status: number }[]) => all.map((r) => r.status).sort();

  it("registers a chat's idea once", async () => {
    const bob = await as("bob");
    const chat = (await bob.call("POST", "/chat/sessions")).data.id;
    const body = { title: "Registered once", summary: "Only one of these." };
    const all = await Promise.all(
      [1, 2, 3, 4].map(() => bob.call("POST", `/chat/sessions/${chat}/register`, body)),
    );
    expect(statuses(all)).toEqual([201, 409, 409, 409]);
    expect(await sql`select 1 from initiatives where title = ${body.title}`).toHaveLength(1);
  });

  it("lets a failed registration be tried again", async () => {
    const bob = await as("bob");
    const chat = (await bob.call("POST", "/chat/sessions")).data.id;
    const body = { title: "Second try", summary: "Works the second time." };
    const omar = await userRow("omar");
    const bad = await bob.call("POST", `/chat/sessions/${chat}/register`, {
      ...body,
      contactPerson: omar.id,
    });
    expect(bad.status).toBe(400);
    expect((await bob.call("POST", `/chat/sessions/${chat}/register`, body)).status).toBe(201);
  });

  it("relates two initiatives once", async () => {
    const bob = await as("bob");
    const fromInitiativeId = await initiativeId("Pricing page experiments");
    const toInitiativeId = await initiativeId("Component library v3").catch(
      async () =>
        (
          await sql`select i.id from initiatives i join teams t on t.id = i.team_id
                   where t.name = 'Design Systems' limit 1`
        )[0]!.id as string,
    );
    await sql`delete from edges`;
    const all = await Promise.all(
      [1, 2, 3, 4].map(() =>
        bob.call("POST", "/edges", { fromInitiativeId, toInitiativeId, type: "builds_on" }),
      ),
    );
    expect(statuses(all)).toEqual([201, 409, 409, 409]);
  });

  it("merges a duplicate once", async () => {
    const alice = await as("alice");
    const [pair] = await sql`select initiative_a_id as a, initiative_b_id as b
                             from initiative_overlaps where status = 'open' limit 1`;
    // Each way round: without a lock both could win and point at each other.
    const all = await Promise.all([
      alice.call("POST", `/initiatives/${pair!.a}/merge`, { intoId: pair!.b }),
      alice.call("POST", `/initiatives/${pair!.b}/merge`, { intoId: pair!.a }),
      alice.call("POST", `/initiatives/${pair!.a}/merge`, { intoId: pair!.b }),
    ]);
    expect(all.filter((r) => r.status < 300)).toHaveLength(1);
    expect(all.every((r) => r.status < 500)).toBe(true);
    const merged = await sql`select 1 from initiatives
                             where id in (${pair!.a}, ${pair!.b}) and merged_into_id is not null`;
    expect(merged).toHaveLength(1);
  });
});
