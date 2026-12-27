import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  and,
  count,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { isUUID } from "class-validator";
import {
  oauthCodes,
  oauthGrants,
  personalAccessTokens,
  teamJoinRequests,
  teams,
  users,
  type Db,
} from "@scry/db";
import { DB } from "../db/db.module";
import type { UpdateUserDto } from "./dto/update-user.dto";
import type { ListUsersQueryDto } from "./dto/list-users.query.dto";
import { escapeLike } from "../initiatives/list-query";
import { AuditService, type AuditActor } from "../audit/audit.service";

// What any signed-in user may see about a colleague: enough to name a
// contact or show a team roster. Role, OIDC subject and timestamps are
// admin-only.
const directoryColumns = {
  id: users.id,
  name: users.name,
  email: users.email,
  teamId: users.teamId,
  teamAdmin: users.teamAdmin,
};

/** Where a page ended: the last person's name and id. */
const encodeCursor = (last: { name: string; id: string }) =>
  Buffer.from(JSON.stringify([last.name, last.id])).toString("base64url");

function decodeCursor(raw: string): { name: string; id: string } {
  try {
    const [name, id] = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown[];
    if (typeof name === "string" && !name.includes("\u0000") && isUUID(id)) {
      return { name, id: id as string };
    }
  } catch {
    // Falls through: not one of ours.
  }
  throw new BadRequestException("That page link is out of date; start again");
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  private async teamName(id: string | null) {
    if (!id) return "no team";
    const [row] = await this.db.select({ name: teams.name }).from(teams).where(eq(teams.id, id));
    return row?.name ?? "a deleted team";
  }

  /** One page of people by name. `full` adds what only admins see. */
  async list(query: ListUsersQueryDto, full: boolean) {
    const limit = query.limit ?? 50;
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const pattern = query.search?.trim() ? `%${escapeLike(query.search.trim())}%` : undefined;
    const rows = await this.db
      .select(full ? getTableColumns(users) : directoryColumns)
      .from(users)
      .where(
        and(
          pattern
            ? or(
                ilike(users.name, pattern),
                ilike(users.email, pattern),
                inArray(
                  users.teamId,
                  this.db.select({ id: teams.id }).from(teams).where(ilike(teams.name, pattern)),
                ),
              )
            : undefined,
          query.teamId ? eq(users.teamId, query.teamId) : undefined,
          query.inTeam ? isNotNull(users.teamId) : undefined,
          after
            ? sql`(${users.name}, ${users.id}) > (${after.name}, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(users.name, users.id)
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? encodeCursor(items.at(-1)!) : null };
  }

  /** Several people by id (to put names to them), in the order asked; unknown ids are skipped. */
  async lookup(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.db.select(directoryColumns).from(users).where(inArray(users.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** What the admin pages need to know about everyone, without loading everyone. */
  async counts() {
    const rows = await this.db
      .select({
        teamId: users.teamId,
        n: count(),
        admins: sql<number>`count(*) filter (where ${users.role} = 'admin')`.mapWith(Number),
        active: sql<number>`count(*) filter (where ${users.deactivatedAt} is null)`.mapWith(Number),
      })
      .from(users)
      .groupBy(users.teamId);
    return {
      total: rows.reduce((sum, r) => sum + r.n, 0),
      admins: rows.reduce((sum, r) => sum + r.admins, 0),
      withoutTeam: rows.find((r) => r.teamId === null)?.active ?? 0,
      perTeam: Object.fromEntries(rows.flatMap((r) => (r.teamId ? [[r.teamId, r.n]] : []))),
    };
  }

  async getOrThrow(id: string) {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!row) throw new NotFoundException("User not found");
    return row;
  }

  async getDirectoryEntry(id: string) {
    const [row] = await this.db
      .select(directoryColumns)
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    if (!row) throw new NotFoundException("User not found");
    return row;
  }

  async update(actor: AuditActor, id: string, dto: UpdateUserDto) {
    const existing = await this.getOrThrow(id);
    if (existing.deactivatedAt) {
      throw new ConflictException(`${existing.name} is deactivated. Reactivate them first`);
    }
    if (existing.role === "admin" && dto.role === "member") {
      const [others] = await this.db
        .select({ admins: count() })
        .from(users)
        .where(and(eq(users.role, "admin"), ne(users.id, id)));
      if (!others?.admins) {
        throw new ConflictException("Scry needs at least one admin — promote someone else first");
      }
    }
    const teamId = dto.teamId !== undefined ? dto.teamId : existing.teamId;
    if (dto.teamId && dto.teamId !== existing.teamId) {
      const [team] = await this.db
        .select({ id: teams.id })
        .from(teams)
        .where(eq(teams.id, dto.teamId));
      if (!team) throw new BadRequestException("Team not found");
    }
    if (dto.teamAdmin && !teamId) {
      throw new BadRequestException("Only someone in a team can be its team admin");
    }
    // Moving teams starts them as an ordinary member of the new one.
    const teamAdmin = teamId !== existing.teamId ? (dto.teamAdmin ?? false) : dto.teamAdmin;
    const [row] = await this.db
      .update(users)
      .set({ ...dto, ...(teamAdmin !== undefined && { teamAdmin }), updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    if (row!.teamAdmin !== existing.teamAdmin && row!.teamId) {
      const team = await this.teamName(row!.teamId);
      await this.audit.record(
        actor,
        row!.teamAdmin ? "team.admin_granted" : "team.admin_revoked",
        row!.teamAdmin
          ? `${actor.name} made ${row!.name} a team admin of ${team}`
          : `${actor.name} took ${row!.name}'s team admin rights for ${team}`,
        { targetType: "user", targetId: id, teamId: row!.teamId },
      );
    }
    if (row!.role !== existing.role) {
      await this.audit.record(
        actor,
        "user.role_changed",
        `${actor.name} changed ${row!.name}'s role from ${existing.role} to ${row!.role}`,
        { targetType: "user", targetId: id, data: { from: existing.role, to: row!.role } },
      );
    }
    if (row!.teamId !== existing.teamId) {
      const [from, to] = await Promise.all([
        this.teamName(existing.teamId),
        this.teamName(row!.teamId),
      ]);
      await this.audit.record(
        actor,
        "user.team_changed",
        `${actor.name} moved ${row!.name} from ${from} to ${to}`,
        {
          targetType: "user",
          targetId: id,
          teamId: row!.teamId ?? existing.teamId,
          data: { fromTeamId: existing.teamId, toTeamId: row!.teamId, from, to },
        },
      );
    }
    return row!;
  }

  /**
   * End everything that lets someone in as this person: sessions, API tokens
   * and connected AI tools. Runs in the caller's transaction.
   */
  private async endAccess(tx: Pick<Db, "update" | "delete">, actor: AuditActor, id: string) {
    const now = new Date();
    await tx.update(users).set({ sessionsValidFrom: now }).where(eq(users.id, id));
    await tx.delete(personalAccessTokens).where(eq(personalAccessTokens.userId, id));
    await tx.delete(oauthCodes).where(eq(oauthCodes.userId, id));
    await tx
      .update(oauthGrants)
      .set({ revokedAt: now, revokedBy: actor.id })
      .where(and(eq(oauthGrants.userId, id), isNull(oauthGrants.revokedAt)));
  }

  private async otherThanSelf(actor: AuditActor, id: string) {
    if (actor.id === id) {
      throw new ConflictException("You can't do this to your own account; ask another admin");
    }
    return this.getOrThrow(id);
  }

  /**
   * Someone left. Their initiatives, comments and history stay; their access
   * ends now, and they leave their team and lose any admin rights, so nobody
   * waits on them to decide something.
   */
  async deactivate(actor: AuditActor, id: string) {
    const person = await this.otherThanSelf(actor, id);
    if (person.deactivatedAt) throw new ConflictException(`${person.name} is already deactivated`);
    const now = new Date();
    const row = await this.db.transaction(async (tx) => {
      await this.endAccess(tx, actor, id);
      await tx
        .delete(teamJoinRequests)
        .where(and(eq(teamJoinRequests.userId, id), eq(teamJoinRequests.status, "pending")));
      const [updated] = await tx
        .update(users)
        .set({ deactivatedAt: now, role: "member", teamId: null, teamAdmin: false, updatedAt: now })
        .where(eq(users.id, id))
        .returning();
      return updated!;
    });
    await this.audit.record(
      actor,
      "user.deactivated",
      `${actor.name} deactivated ${person.name}'s account`,
      {
        targetType: "user",
        targetId: id,
        teamId: person.teamId,
        data: { role: person.role, team: await this.teamName(person.teamId) },
      },
    );
    return row;
  }

  /** They can sign in again, as a member without a team. */
  async reactivate(actor: AuditActor, id: string) {
    const person = await this.otherThanSelf(actor, id);
    if (!person.deactivatedAt) throw new ConflictException(`${person.name} isn't deactivated`);
    const [row] = await this.db
      .update(users)
      .set({ deactivatedAt: null, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    await this.audit.record(
      actor,
      "user.reactivated",
      `${actor.name} reactivated ${person.name}'s account`,
      { targetType: "user", targetId: id },
    );
    return row!;
  }

  /**
   * A lost laptop, or an account recreated at the identity provider: sign
   * them out everywhere, and let their next sign-in link by email again.
   */
  async resetAccess(actor: AuditActor, id: string) {
    const person = await this.otherThanSelf(actor, id);
    const row = await this.db.transaction(async (tx) => {
      await this.endAccess(tx, actor, id);
      const [updated] = await tx
        .update(users)
        .set({ oidcIssuer: null, oidcSubject: null, updatedAt: new Date() })
        .where(eq(users.id, id))
        .returning();
      return updated!;
    });
    await this.audit.record(
      actor,
      "user.access_reset",
      `${actor.name} reset ${person.name}'s access`,
      { targetType: "user", targetId: id },
    );
    return row;
  }
}
