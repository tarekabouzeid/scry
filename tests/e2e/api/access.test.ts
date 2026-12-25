import { createRequire } from "node:module";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, resetDemo, sql, userRow, waitFor } from "../support/scry";
import { env } from "../support/env";

// Who can get in, and how an admin cuts someone off.

const redirectUri = "http://localhost:8765/callback";

const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(env.apiUrl + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
};

/** Connect an AI tool as someone: register, approve, exchange the code. */
async function connectTool(person: Awaited<ReturnType<typeof as>>) {
  const client = (await post("/oauth/register", { redirect_uris: [redirectUri] })).data.client_id;
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client,
    redirect_uri: redirectUri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const start = await fetch(`${env.apiUrl}/oauth/authorize?${query}`, { redirect: "manual" });
  const request = new URL(start.headers.get("location")!).searchParams.get("request");
  const decided = await person.call("POST", "/oauth/decision", { request, allow: true });
  const code = new URL(decided.data.redirect).searchParams.get("code");
  const issued = await post("/oauth/token", {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: client,
    code_verifier: verifier,
  });
  expect(issued.status).toBe(200);
  const refresh = (token: string) =>
    post("/oauth/token", { grant_type: "refresh_token", refresh_token: token, client_id: client });
  return { ...(issued.data as { access_token: string; refresh_token: string }), refresh };
}

const useTool = async (token: string) =>
  (
    await post(
      "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { authorization: `Bearer ${token}` },
    )
  ).status;

const useApi = async (token: string) =>
  (await fetch(`${env.apiUrl}/auth/me`, { headers: { authorization: `Bearer ${token}` } })).status;

beforeAll(async () => {
  await resetDemo();
  await (await as("alice")).call("PUT", "/admin/mcp", { enabled: true });
});

describe("signing in", () => {
  // The suite has no IdP, so call the api's own account matching directly.
  const load = createRequire(new URL("../../../apps/api/package.json", import.meta.url));
  const { UserService } = load("./dist/auth/user.service.js");
  const conn = load("@scry/db").createDb(env.databaseUrl, { max: 1 });
  const accounts = new UserService(conn.db);
  const iss = "https://idp.example.com";
  const signIn = (claims: Record<string, unknown>) =>
    accounts.upsertFromOidcClaims({ iss, emailVerified: true, ...claims });

  beforeEach(async () => {
    await sql`update users set oidc_issuer = null, oidc_subject = null`;
  });
  afterAll(() => conn.sql.end());

  it("links an account Scry already knows on its first sign-in", async () => {
    const bob = await userRow("bob");
    expect((await signIn({ sub: "bob-1", email: "Bob@Example.com" })).id).toBe(bob.id);
    // From then on the identity counts, not the email.
    expect((await signIn({ sub: "bob-1", email: "robert@example.com" })).id).toBe(bob.id);
    await signIn({ sub: "bob-1", email: "bob@example.com" });
  });

  it("refuses another identity that arrives with someone's email", async () => {
    await signIn({ sub: "alice-1", email: "alice@example.com" });
    await expect(signIn({ sub: "intruder", email: "alice@example.com" })).rejects.toThrow(
      /already linked/,
    );
    await expect(signIn({ sub: "intruder", email: "ALICE@example.com" })).rejects.toThrow(
      /already linked/,
    );
  });

  it("refuses an email the identity provider says isn't verified", async () => {
    await expect(
      signIn({ sub: "x", email: "alice@example.com", emailVerified: false }),
    ).rejects.toThrow(/verified/);
    expect((await userRow("alice")).role).toBe("admin");
  });

  it("links by email again when the install moves to another identity provider", async () => {
    const bob = await userRow("bob");
    await signIn({ sub: "bob-1", email: "bob@example.com" });
    const moved = await signIn({
      iss: "https://new.example.com",
      sub: "b",
      email: "bob@example.com",
    });
    expect(moved.id).toBe(bob.id);
  });

  it("doesn't take another person's email when someone's address changes", async () => {
    await signIn({ sub: "bob-1", email: "bob@example.com" });
    const row = await signIn({ sub: "bob-1", email: "alice@example.com" });
    expect(row.email).toBe("bob@example.com");
  });

  it("refuses a deactivated person", async () => {
    const mia = await userRow("mia");
    await signIn({ sub: "mia-1", email: "mia@example.com" });
    await sql`update users set deactivated_at = now() where id = ${mia.id}`;
    await expect(signIn({ sub: "mia-1", email: "mia@example.com" })).rejects.toThrow(/deactivated/);
    await sql`update users set deactivated_at = null where id = ${mia.id}`;
  });
});

describe("cutting someone off", () => {
  it("deactivating ends sessions, API tokens and AI tools at once, for good", async () => {
    const alice = await as("alice");
    const bob = await as("bob");
    const token = (await bob.call("POST", "/auth/pat", { name: "script" })).data.token;
    const tool = await connectTool(bob);
    expect([await useApi(token), await useTool(tool.access_token)]).toEqual([200, 200]);

    const done = await alice.call("POST", `/users/${bob.user.id}/deactivate`);
    expect(done.status).toBe(200);
    expect(done.data).toMatchObject({ role: "member", teamId: null, teamAdmin: false });
    expect(done.data.deactivatedAt).toBeTruthy();

    const locked = async () => [
      (await bob.call("GET", "/auth/me")).status,
      await useApi(token),
      await useTool(token),
      await useTool(tool.access_token),
      (await tool.refresh(tool.refresh_token)).status,
    ];
    expect(await locked()).toEqual([401, 401, 401, 401, 400]);

    // Rights can't be given back by accident, and coming back starts clean.
    const promote = await alice.call("PATCH", `/users/${bob.user.id}`, { role: "admin" });
    expect(promote.status).toBe(409);
    expect((await alice.call("POST", `/users/${bob.user.id}/reactivate`)).status).toBe(200);
    expect(await locked()).toEqual([401, 401, 401, 401, 400]);

    const log = (await alice.call("GET", "/admin/audit")).data as { action: string }[];
    expect(log.map((e) => e.action)).toEqual(
      expect.arrayContaining(["user.deactivated", "user.reactivated"]),
    );
  });

  it("resetting access signs someone out everywhere but keeps their account", async () => {
    const alice = await as("alice");
    const sam = await as("sam");
    const token = (await sam.call("POST", "/auth/pat", { name: "lost laptop" })).data.token;
    await sql`update users set oidc_issuer = 'i', oidc_subject = 'sam-1' where id = ${sam.user.id}`;
    // A session is dated to the second; the reset must come after it.
    await new Promise((r) => setTimeout(r, 1100));
    expect((await alice.call("POST", `/users/${sam.user.id}/reset-access`)).status).toBe(200);
    expect([(await sam.call("GET", "/auth/me")).status, await useApi(token)]).toEqual([401, 401]);
    const [row] = await sql`select team_id, oidc_subject from users where id = ${sam.user.id}`;
    expect(row).toMatchObject({ team_id: sam.user.team_id, oidc_subject: null });
    await waitFor(
      async () => (await (await as("sam")).call("GET", "/auth/me")).status === 200,
      "a new session to work",
    );
  });

  it("is for admins only, and never on yourself", async () => {
    const alice = await as("alice");
    const dan = await as("dan");
    for (const action of ["deactivate", "reactivate", "reset-access"]) {
      expect((await dan.call("POST", `/users/${alice.user.id}/${action}`)).status).toBe(403);
    }
    expect((await alice.call("POST", `/users/${alice.user.id}/deactivate`)).status).toBe(409);
  });
});

describe("refresh tokens", () => {
  it("a replayed one ends the whole connection", async () => {
    const tool = await connectTool(await as("dan"));
    const first = await tool.refresh(tool.refresh_token);
    const second = await tool.refresh(first.data.refresh_token);
    expect([first.status, second.status]).toEqual([200, 200]);
    // Rotated a while ago, so this isn't a tool retrying a lost answer.
    await sql`update oauth_grants set refresh_rotated_at = now() - interval '5 minutes'`;
    expect((await tool.refresh(tool.refresh_token)).data.error).toBe("invalid_grant");
    expect((await tool.refresh(second.data.refresh_token)).status).toBe(400);
    expect(await useTool(second.data.access_token)).toBe(401);
  });

  it("a retry right after rotating is refused, but keeps the connection", async () => {
    const tool = await connectTool(await as("dan"));
    const first = await tool.refresh(tool.refresh_token);
    expect((await tool.refresh(tool.refresh_token)).status).toBe(400);
    expect((await tool.refresh(first.data.refresh_token)).status).toBe(200);
  });

  it("a made-up one can't end somebody's connection", async () => {
    const tool = await connectTool(await as("dan"));
    await sql`update oauth_grants set refresh_rotated_at = now() - interval '5 minutes'`;
    expect((await tool.refresh(tool.refresh_token.slice(0, -4) + "AAAA")).status).toBe(400);
    expect((await tool.refresh(tool.refresh_token)).status).toBe(200);
  });
});

describe("the edges", () => {
  it("sends headers that stop framing and content sniffing", async () => {
    for (const url of [`${env.webUrl}/connect`, `${env.apiUrl}/health`]) {
      const { headers } = await fetch(url);
      expect(headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(headers.get("x-frame-options")).toBe("DENY");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(headers.get("x-powered-by")).toBeNull();
    }
  });

  // Last: it uses up this address's sign-in budget for a minute.
  it("limits sign-in endpoints by address, whatever credential is sent", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 35; i++) {
      const r = await post("/oauth/revoke", {}, { authorization: `Bearer ${randomUUID()}` });
      statuses.push(r.status);
    }
    expect(statuses[0]).toBe(200);
    expect(statuses.at(-1)).toBe(429);
  });

  it("doesn't register AI tools while they're turned off", async () => {
    await (await as("alice")).call("PUT", "/admin/mcp", { enabled: false });
    const before = await sql`select 1 from oauth_clients`;
    expect((await post("/oauth/register", { redirect_uris: [redirectUri] })).status).toBe(403);
    expect(await sql`select 1 from oauth_clients`).toHaveLength(before.length);
  });
});
