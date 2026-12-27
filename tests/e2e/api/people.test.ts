import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, initiativeId, resetDemo, sql, userRow, waitFor } from "../support/scry";
import { Mailbox } from "../support/mailbox";
import { env } from "../support/env";

type Client = Awaited<ReturnType<typeof as>>;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  await resetDemo();
  alice = await as("alice");
  bob = await as("bob");
});

describe("finding people", () => {
  const names = (r: { data: any }) => r.data.items.map((u: { name: string }) => u.name);

  it("pages through everyone in name order", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: any = await bob.call(
        "GET",
        `/users?limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      expect(page.data.items.length).toBeLessThanOrEqual(4);
      seen.push(...names(page));
      cursor = page.data.nextCursor;
    } while (cursor);
    const all = await sql`select name from users order by name, id`;
    expect(seen).toEqual(all.map((u) => u.name));
    expect((await bob.call("GET", "/users?cursor=nonsense")).status).toBe(400);
    expect((await bob.call("GET", "/users?limit=5000")).status).toBe(400);
  });

  it("searches names, emails and team names, and filters by team", async () => {
    expect(names(await bob.call("GET", "/users?search=martinez"))).toEqual(["Bob Martinez"]);
    expect(names(await bob.call("GET", "/users?search=LENA@"))).toEqual(["Lena Vogel"]);
    expect(names(await bob.call("GET", "/users?search=design%20sys"))).toContain("Lena Vogel");
    expect(names(await bob.call("GET", "/users?search=%25"))).toEqual([]);
    const team = bob.user.team_id!;
    const inTeam = (await bob.call("GET", `/users?teamId=${team}`)).data.items;
    expect(inTeam.length).toBeGreaterThan(0);
    expect(inTeam.every((u: any) => u.teamId === team)).toBe(true);
    const placed = (await bob.call("GET", "/users?inTeam=true")).data.items;
    expect(placed.every((u: any) => u.teamId)).toBe(true);
  });

  it("looks people up by id, and counts them for admins", async () => {
    const lena = await userRow("lena");
    const found = await bob.call("GET", `/users/lookup?ids=${lena.id},${bob.user.id}`);
    expect(found.data.map((u: any) => u.name)).toEqual(["Lena Vogel", "Bob Martinez"]);
    const [row] = await sql`select count(*)::int as total,
      count(*) filter (where role = 'admin')::int as admins,
      count(*) filter (where team_id is null and deactivated_at is null)::int as "withoutTeam"
      from users`;
    const counts = (await alice.call("GET", "/users/counts")).data;
    expect(counts).toMatchObject(row!);
    expect(counts.perTeam[bob.user.team_id!]).toBeGreaterThan(0);
    expect((await bob.call("GET", "/users/counts")).status).toBe(403);
  });
});

describe("other people's API tokens", () => {
  it("an admin sees and revokes one, and leaves the rest working", async () => {
    const make = async (name: string) =>
      (await bob.call("POST", "/auth/pat", { name })).data.token as string;
    const [lost, kept] = [await make("lost laptop"), await make("ci")];
    const listed = await alice.call("GET", `/users/${bob.user.id}/tokens`);
    expect(listed.data.map((t: any) => t.name).sort()).toEqual(["ci", "lost laptop"]);
    expect(JSON.stringify(listed.data)).not.toMatch(/hash|scry_pat/i);

    const id = listed.data.find((t: any) => t.name === "lost laptop").id;
    const path = `/users/${bob.user.id}/tokens/${id}`;
    expect((await bob.call("DELETE", path)).status).toBe(403);
    expect((await bob.call("GET", `/users/${bob.user.id}/tokens`)).status).toBe(403);
    expect((await alice.call("DELETE", `/users/${alice.user.id}/tokens/${id}`)).status).toBe(404);
    expect((await alice.call("DELETE", path)).status).toBe(204);
    const use = async (token: string) =>
      (await fetch(`${env.apiUrl}/auth/me`, { headers: { authorization: `Bearer ${token}` } }))
        .status;
    expect([await use(lost), await use(kept)]).toEqual([401, 200]);
    const [entry] = await sql`select summary from audit_log where action = 'token.revoked'
                              order by created_at desc limit 1`;
    expect(entry!.summary).toBe(`Alice Chen revoked Bob Martinez's API token "lost laptop"`);
  });
});

describe("email", () => {
  const mailbox = new Mailbox();
  beforeAll(() => mailbox.open());
  afterAll(() => mailbox.close());

  it("sends someone's notifications to them once they ask for it", async () => {
    expect((await bob.call("GET", "/me/preferences")).data).toEqual({
      emailNotifications: false,
      emailAvailable: true,
    });
    const id = await initiativeId("Pricing page experiments");
    const dan = await as("dan");
    await dan.call("POST", `/initiatives/${id}/comments`, { body: "Before opting in" });
    const on = await bob.call("PATCH", "/me/preferences", { emailNotifications: true });
    expect(on.data.emailNotifications).toBe(true);
    await dan.call("POST", `/initiatives/${id}/comments`, { body: "Line one\nBcc: x@evil.test" });
    await waitFor(async () => mailbox.to("bob@example.com").length > 0, "Bob's email");

    const [mail, ...more] = mailbox.to("bob@example.com");
    expect(more).toHaveLength(0);
    expect(mail!.raw).toContain("Line one");
    expect(mail!.raw).toContain(`/?i=${id}`);
    // What people write stays text: it can't add headers.
    expect(mail!.raw.split("\r\n\r\n")[0]).not.toMatch(/^Bcc:/im);
    expect(mailbox.mails.every((m) => m.to === "bob@example.com")).toBe(true);
    expect((await bob.call("PATCH", "/me/preferences", { emailNotifications: null })).status).toBe(
      400,
    );
  });

  it("keeps the weekly digest short, however much changed", async () => {
    const [bobs] = await sql`select team_id from users where id = ${bob.user.id}`;
    await sql`insert into initiatives (title, summary, team_id, submitted_by, contact_person)
      select 'Bulk ' || n, 'x', ${bobs!.team_id}, ${bob.user.id}, ${bob.user.id}
      from generate_series(1, 300) n`;
    expect((await alice.call("POST", "/notifications/digest/trigger")).status).toBe(201);
    await waitFor(async () => mailbox.to("everyone@example.com").length > 0, "the digest");
    const { raw } = mailbox.to("everyone@example.com")[0]!;
    expect(raw).toMatch(/3\d\d new/);
    expect(raw.match(/• \[/g)!.length).toBeLessThanOrEqual(40);
    expect(raw).toMatch(/and \d+ more/);
  });
});
