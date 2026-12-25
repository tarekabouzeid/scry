import { BadRequestException, NotFoundException } from "@nestjs/common";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { initiatives, type Db, type InitiativeRow } from "@scry/db";
import type { AuthenticatedUser } from "../auth/types";

// A restricted initiative is for the team that owns it, its submitter and
// contact, and admins. To everyone else it doesn't exist: reading or writing
// it is a 404, and lists, counts and search leave it out.
//
// Views everyone shares (the brief, the graph, tags in use, the digest, chat
// alerts) leave restricted work out for everybody, so they stay the same for
// all and can be cached. Relationships, demand, duplicate flags and merges
// tell one team about another's work, so restricted work has none:
// `lockShared` guards each place that adds one, and an initiative that has
// any can't be restricted.

export type Viewer = Pick<AuthenticatedUser, "id" | "role" | "teamId">;

/** For a query on `initiatives`: only what this person may see. */
export function visibleTo(viewer: Viewer): SQL | undefined {
  if (viewer.role === "admin") return undefined;
  return or(
    eq(initiatives.restricted, false),
    viewer.teamId ? eq(initiatives.teamId, viewer.teamId) : undefined,
    eq(initiatives.submittedBy, viewer.id),
    eq(initiatives.contactPerson, viewer.id),
  );
}

/** The same rule for a row in hand. */
export function canSee(
  viewer: Viewer,
  row: Pick<InitiativeRow, "restricted" | "teamId" | "submittedBy" | "contactPerson">,
): boolean {
  return (
    !row.restricted ||
    viewer.role === "admin" ||
    (viewer.teamId !== null && viewer.teamId === row.teamId) ||
    row.submittedBy === viewer.id ||
    row.contactPerson === viewer.id
  );
}

/** 404 unless it exists and this person may see it. */
export async function assertVisible(db: Db, viewer: Viewer, id: string): Promise<void> {
  const [row] = await db
    .select({ id: initiatives.id })
    .from(initiatives)
    .where(and(eq(initiatives.id, id), visibleTo(viewer)))
    .limit(1);
  if (!row) throw new NotFoundException("Initiative not found");
}

export const RESTRICTED_MESSAGE =
  "A restricted initiative can't be connected to other teams' work. Remove the restriction first.";

/**
 * Before connecting initiatives to other teams' work, inside a transaction:
 * holds the rows so none can be restricted until it commits.
 */
export async function lockShared(tx: Pick<Db, "select">, ids: string[]): Promise<void> {
  const rows = await tx
    .select({ id: initiatives.id, restricted: initiatives.restricted })
    .from(initiatives)
    .where(inArray(initiatives.id, ids))
    .orderBy(initiatives.id)
    .for("share");
  if (rows.length < new Set(ids).size) throw new NotFoundException("Initiative not found");
  if (rows.some((r) => r.restricted)) throw new BadRequestException(RESTRICTED_MESSAGE);
}
