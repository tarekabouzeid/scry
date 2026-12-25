import { Inject, Injectable } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { users, type Db } from "@scry/db";
import { DB } from "../db/db.module";
import type { AuthenticatedUser } from "./types";

/**
 * People made admin when they sign in: INITIAL_ADMIN_EMAILS, comma separated.
 * Never "whoever signs in first", which would hand an install to anyone the
 * identity provider lets in.
 */
export function initialAdminEmails(raw = process.env.INITIAL_ADMIN_EMAILS): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

export interface OidcClaims {
  iss: string;
  sub: string;
  email: string;
  /** False only when the provider says so: plenty never send the claim. */
  emailVerified: boolean;
  name?: string;
  employeeId?: string;
}

/** Why someone the identity provider let in can't use Scry. Safe to show them. */
export class SignInRefusedError extends Error {}

@Injectable()
export class UserService {
  constructor(@Inject(DB) private readonly db: Db) {}

  toAuthenticatedUser(row: typeof users.$inferSelect): AuthenticatedUser {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      teamId: row.teamId,
      teamAdmin: row.teamId !== null && row.teamAdmin,
      tourSeenAt: row.tourSeenAt?.toISOString() ?? null,
    };
  }

  async markTourSeen(id: string) {
    await this.db.update(users).set({ tourSeenAt: new Date() }).where(eq(users.id, id));
  }

  private async anyAdmin() {
    const [row] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, "admin"))
      .limit(1);
    return !!row;
  }

  async findById(id: string) {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ?? null;
  }

  private async findByIdentity(claims: OidcClaims) {
    const [row] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.oidcIssuer, claims.iss), eq(users.oidcSubject, claims.sub)))
      .limit(1);
    return row;
  }

  private async findByEmail(email: string) {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(sql`lower(${users.email})`, email))
      .limit(1);
    return row;
  }

  /**
   * People are matched on the provider's issuer and subject, never on email
   * alone: emails change hands. An email only links an account nobody has
   * signed in to yet, or one from another provider (the operator moved the
   * install), and only if the provider doesn't call it unverified.
   *
   * First login creates the user with no team — the onboarding flow picks up
   * from there (admins don't need a team). Identity fields (name/email/employeeId) always
   * come from OIDC claims, never edited by hand; only team/role are native.
   */
  async upsertFromOidcClaims(claims: OidcClaims) {
    const email = claims.email.trim().toLowerCase();
    const known = await this.findByIdentity(claims);
    if (!known && !claims.emailVerified) {
      throw new SignInRefusedError(
        "Your identity provider says your email address isn't verified. Verify it there, then sign in again.",
      );
    }
    const holder = await this.findByEmail(email);
    const existing = known ?? holder;
    if (!known && holder?.oidcSubject && holder.oidcIssuer === claims.iss) {
      throw new SignInRefusedError(
        "This email address is already linked to another sign-in. Ask a Scry admin to reset your access.",
      );
    }
    if (existing?.deactivatedAt) {
      throw new SignInRefusedError("Your Scry account is deactivated. Ask a Scry admin.");
    }

    // Admin rights come from the address, so only a verified one counts.
    const listed = claims.emailVerified && initialAdminEmails().has(email);
    if (existing) {
      // A listed person is promoted only if the install has no admin at all
      // (a way back in), so demoting them later sticks.
      const promote = listed && existing.role !== "admin" && !(await this.anyAdmin());
      // A changed address follows them, unless it's unverified or someone else has it.
      const free = !holder || holder.id === existing.id;
      const [updated] = await this.db
        .update(users)
        .set({
          name: claims.name ?? existing.name,
          email: free && claims.emailVerified ? email : existing.email,
          oidcIssuer: claims.iss,
          oidcSubject: claims.sub,
          employeeId: claims.employeeId ?? existing.employeeId,
          ...(promote && { role: "admin" as const }),
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing.id))
        .returning();
      return updated!;
    }

    const [created] = await this.db
      .insert(users)
      .values({
        email,
        oidcIssuer: claims.iss,
        oidcSubject: claims.sub,
        name: claims.name ?? claims.email,
        employeeId: claims.employeeId,
        role: listed ? "admin" : "member",
        teamId: null,
      })
      .returning();
    return created!;
  }
}
