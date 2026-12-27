import { BadRequestException, Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { isUUID } from "class-validator";
import type { Queue } from "bullmq";
import { and, desc, eq, exists, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import {
  initiatives,
  notifications,
  subscriptions,
  teams,
  users,
  type Db,
  type PublicInitiativeRow,
} from "@scry/db";
import { DB } from "../db/db.module";
import type { AuthenticatedUser } from "../auth/types";
import { canSee, visibleTo, type Viewer } from "../common/visibility";
import { MailerService } from "./mailer.service";
import {
  DIGEST_LIST_MAX,
  EMAIL_JOB,
  EMAIL_QUEUE_TOKEN,
  type EmailJob,
} from "./notifications.constants";

export type NotificationKind = (typeof notifications.$inferInsert)["kind"];
export type SubscriptionTarget = (typeof subscriptions.$inferInsert)["targetType"];

export interface NotifyEvent {
  kind: NotificationKind;
  initiative: Pick<
    PublicInitiativeRow,
    "id" | "title" | "teamId" | "tags" | "submittedBy" | "contactPerson" | "restricted"
  >;
  /** Who caused it — never notified about their own action. Null for system events. */
  actor: Pick<AuthenticatedUser, "id"> | null;
  text: string;
  /** Also notify the initiative's submitter + contact person, subscribed or not. */
  includeOwners?: boolean;
  /** Also notify these people (e.g. the team's admins), subscribed or not. */
  alsoNotify?: string[];
  data?: Record<string, unknown>;
}

interface Digest {
  text: string;
  newCount: number;
  updatedCount: number;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly config: ConfigService,
    private readonly mailer: MailerService,
    @Inject(EMAIL_QUEUE_TOKEN) private readonly emailQueue: Queue<EmailJob>,
  ) {}

  /** Only those who may see it: a follower of the team or a tag might not. */
  private async whoCanSee(initiative: NotifyEvent["initiative"], userIds: Set<string>) {
    if (!initiative.restricted || !userIds.size) return [...userIds];
    const people = await this.db
      .select({ id: users.id, role: users.role, teamId: users.teamId })
      .from(users)
      .where(inArray(users.id, [...userIds]));
    return people.filter((person) => canSee(person, initiative)).map((person) => person.id);
  }

  /** Put it in their inboxes, and queue an email for those who want one. */
  private async deliver(rows: (typeof notifications.$inferInsert)[]) {
    if (!rows.length) return;
    const added = await this.db
      .insert(notifications)
      .values(rows)
      .returning({ id: notifications.id, userId: notifications.userId });
    if (!this.mailer.configured) return;
    const wanting = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.emailNotifications, true),
          isNull(users.deactivatedAt),
          inArray(
            users.id,
            added.map((n) => n.userId),
          ),
        ),
      );
    const wants = new Set(wanting.map((u) => u.id));
    const jobs = added
      .filter((n) => wants.has(n.userId))
      .map((n) => ({
        name: "send",
        data: { notificationId: n.id },
        opts: { ...EMAIL_JOB, jobId: `mail-${n.id}` },
      }));
    if (!jobs.length) return;
    // Not awaited: with Redis down it would hang the request (see JobsService).
    this.emailQueue
      .addBulk(jobs)
      .catch((err: Error) => this.logger.error(`Failed to queue emails: ${err.message}`));
  }

  /** Checked again when it's sent: they may have changed their mind, or lost access. */
  async sendNotificationEmail(id: string): Promise<void> {
    const [row] = await this.db
      .select({ text: notifications.text, initiativeId: notifications.initiativeId, user: users })
      .from(notifications)
      .innerJoin(users, eq(users.id, notifications.userId))
      .where(eq(notifications.id, id));
    if (!row || !row.user.emailNotifications || row.user.deactivatedAt) return;
    if (row.initiativeId) {
      const [visible] = await this.db
        .select({ id: initiatives.id })
        .from(initiatives)
        .where(and(eq(initiatives.id, row.initiativeId), visibleTo(row.user)));
      if (!visible) return;
    }
    const web = this.config.get<string>("WEB_ORIGIN") ?? "";
    await this.mailer.send({
      to: row.user.email,
      subject: row.text.length > 100 ? `${row.text.slice(0, 99)}…` : row.text,
      text: [
        row.text,
        "",
        row.initiativeId ? `${web}/?i=${row.initiativeId}` : web,
        "",
        "You get these because email is on in Scry, under Settings → Following.",
      ].join("\n"),
    });
  }

  async preferences(userId: string) {
    const [row] = await this.db
      .select({ emailNotifications: users.emailNotifications })
      .from(users)
      .where(eq(users.id, userId));
    return {
      emailNotifications: row?.emailNotifications ?? false,
      emailAvailable: this.mailer.configured,
    };
  }

  async updatePreferences(userId: string, dto: { emailNotifications?: boolean }) {
    if (dto.emailNotifications !== undefined) {
      await this.db
        .update(users)
        .set({ emailNotifications: dto.emailNotifications })
        .where(eq(users.id, userId));
    }
    return this.preferences(userId);
  }

  /**
   * Fan an event out to everyone following it: explicit subscribers of the
   * initiative, its team, or any of its tags — plus its owners when the
   * event is something done *to* their work by someone else. Best-effort:
   * a notification failure never fails the action that triggered it.
   */
  async notify(event: NotifyEvent): Promise<void> {
    try {
      const { initiative } = event;
      const conditions = [
        and(
          eq(subscriptions.targetType, "initiative"),
          eq(subscriptions.targetValue, initiative.id),
        ),
        and(eq(subscriptions.targetType, "team"), eq(subscriptions.targetValue, initiative.teamId)),
      ];
      if (initiative.tags.length) {
        conditions.push(
          and(
            eq(subscriptions.targetType, "tag"),
            inArray(subscriptions.targetValue, initiative.tags),
          ),
        );
      }
      const subscribers = await this.db
        .selectDistinct({ userId: subscriptions.userId })
        .from(subscriptions)
        .where(or(...conditions));

      const recipients = new Set(subscribers.map((s) => s.userId));
      if (event.includeOwners) {
        recipients.add(initiative.submittedBy);
        recipients.add(initiative.contactPerson);
      }
      for (const id of event.alsoNotify ?? []) recipients.add(id);
      if (event.actor) recipients.delete(event.actor.id);

      await this.deliver(
        (await this.whoCanSee(initiative, recipients)).map((userId) => ({
          userId,
          kind: event.kind,
          initiativeId: initiative.id,
          actorId: event.actor?.id ?? null,
          text: event.text,
          data: event.data ?? {},
        })),
      );

      // The team chat is for everyone.
      if (!initiative.restricted) this.sendAlert(event.text);
    } catch (err) {
      this.logger.warn(`Failed to notify ${event.kind}: ${(err as Error).message}`);
    }
  }

  /**
   * Tell specific people, not followers: a request to join a team or to
   * merge into their work, and the answer. Never the actor; best-effort
   * like notify().
   */
  async notifyPeople(event: {
    userIds: string[];
    kind: "team_request" | "team_update" | "merge_request" | "merge_update";
    text: string;
    /** What it's about, so the inbox can open it. */
    initiativeId?: string;
    actor?: { id: string } | null;
    data?: Record<string, unknown>;
  }): Promise<void> {
    try {
      const recipients = [...new Set(event.userIds)].filter((id) => id !== event.actor?.id);
      if (!recipients.length) return;
      await this.deliver(
        recipients.map((userId) => ({
          userId,
          kind: event.kind,
          initiativeId: event.initiativeId ?? null,
          actorId: event.actor?.id ?? null,
          text: event.text,
          data: event.data ?? {},
        })),
      );
      // Merge requests reach the team chat like other initiative events.
      if (event.initiativeId) this.sendAlert(event.text);
    } catch (err) {
      this.logger.warn(`Failed to notify ${event.kind}: ${(err as Error).message}`);
    }
  }

  /** A team's team admins (none if it has none). */
  async teamAdminIds(teamId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.teamId, teamId), eq(users.teamAdmin, true)));
    return rows.map((u) => u.id);
  }

  /** Who decides on a team's join requests: its team admins, or admins if it has none. */
  async teamDeciders(teamId: string): Promise<string[]> {
    const teamAdmins = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.teamId, teamId), eq(users.teamAdmin, true)));
    return teamAdmins.length ? teamAdmins.map((u) => u.id) : this.adminIds();
  }

  async adminIds(): Promise<string[]> {
    const admins = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, "admin"));
    return admins.map((u) => u.id);
  }

  /**
   * Real-time alerts to the team chat webhook — opt-in via
   * NOTIFICATIONS_ALERTS=true so existing digest-only setups don't suddenly
   * get a message per event. Fire-and-forget.
   */
  private sendAlert(text: string): void {
    if (this.config.get<string>("NOTIFICATIONS_ALERTS") !== "true") return;
    this.sendWebhook(`🔮 ${text}`).catch((err: Error) =>
      this.logger.warn(`Alert webhook failed: ${err.message}`),
    );
  }

  async inbox(user: Viewer) {
    const mine = and(
      eq(notifications.userId, user.id),
      // About no initiative, or one they can still see (it may be restricted since).
      or(
        isNull(notifications.initiativeId),
        exists(
          this.db
            .select({ one: sql`1` })
            .from(initiatives)
            .where(and(eq(initiatives.id, notifications.initiativeId), visibleTo(user))),
        ),
      ),
    );
    const [items, [unread]] = await Promise.all([
      this.db
        .select({
          id: notifications.id,
          kind: notifications.kind,
          initiativeId: notifications.initiativeId,
          actorId: notifications.actorId,
          text: notifications.text,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
        })
        .from(notifications)
        .where(mine)
        .orderBy(desc(notifications.createdAt))
        .limit(50),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(mine, isNull(notifications.readAt))),
    ]);
    return { items, unreadCount: unread?.count ?? 0 };
  }

  async markRead(userId: string, id?: string) {
    await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.userId, userId),
          isNull(notifications.readAt),
          id ? eq(notifications.id, id) : undefined,
        ),
      );
  }

  async listSubscriptions(userId: string) {
    return this.db
      .select({
        id: subscriptions.id,
        targetType: subscriptions.targetType,
        targetValue: subscriptions.targetValue,
        createdAt: subscriptions.createdAt,
      })
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId))
      .orderBy(subscriptions.createdAt);
  }

  async subscribe(user: Viewer, targetType: SubscriptionTarget, targetValue: string) {
    const userId = user.id;
    const value = targetType === "tag" ? targetValue.trim().toLowerCase() : targetValue;
    // Following a tag nobody uses would never notify anyone; it's almost always a typo.
    if (targetType === "tag") {
      const [used] = await this.db.execute<{ one: number }>(
        sql`select 1 as one from initiatives where merged_into_id is null and not restricted and ${value} = any(tags) limit 1`,
      );
      if (!used) throw new BadRequestException(`No initiative is tagged #${value}`);
    } else {
      const table = targetType === "team" ? teams : initiatives;
      const [found] = isUUID(value)
        ? await this.db
            .select({ id: table.id })
            .from(table)
            .where(
              and(eq(table.id, value), targetType === "initiative" ? visibleTo(user) : undefined),
            )
            .limit(1)
        : [];
      if (!found) {
        throw new BadRequestException(
          targetType === "team" ? "Team not found" : "Initiative not found",
        );
      }
    }
    await this.db
      .insert(subscriptions)
      .values({ userId, targetType, targetValue: value })
      .onConflictDoNothing();
    const [row] = await this.db
      .select()
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.userId, userId),
          eq(subscriptions.targetType, targetType),
          eq(subscriptions.targetValue, value),
        ),
      )
      .limit(1);
    return row!;
  }

  async unsubscribe(userId: string, id: string) {
    await this.db
      .delete(subscriptions)
      .where(and(eq(subscriptions.id, id), eq(subscriptions.userId, userId)));
  }

  async buildDigest(sinceDays = 7): Promise<Digest> {
    const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
    // It goes to one address for everyone, so restricted work stays out.
    const changed = and(gte(initiatives.updatedAt, since), eq(initiatives.restricted, false));
    const isNew = gte(initiatives.createdAt, since);
    const newest = (which: SQL) =>
      this.db
        .select({ title: initiatives.title, team: teams.name })
        .from(initiatives)
        .innerJoin(teams, eq(teams.id, initiatives.teamId))
        .where(and(changed, which))
        .orderBy(desc(initiatives.updatedAt), desc(initiatives.id))
        .limit(DIGEST_LIST_MAX);

    const [[counts], newOnes, updatedOnes] = await Promise.all([
      this.db
        .select({
          created: sql<number>`count(*) filter (where ${isNew})`.mapWith(Number),
          all: sql<number>`count(*)`.mapWith(Number),
        })
        .from(initiatives)
        .where(changed),
      newest(isNew),
      newest(lt(initiatives.createdAt, since)),
    ]);
    const newCount = counts?.created ?? 0;
    const updatedCount = (counts?.all ?? 0) - newCount;

    const section = (heading: string, rows: typeof newOnes, total: number) => {
      if (!rows.length) return [];
      const more = total - rows.length;
      return [
        heading,
        ...rows.map((i) => `  • [${i.team}] ${i.title}`),
        ...(more > 0 ? [`  …and ${more} more`] : []),
        "",
      ];
    };
    const text = [
      `Scry weekly digest — ${newCount} new, ${updatedCount} updated`,
      "",
      ...section("New initiatives:", newOnes, newCount),
      ...section("Updated initiatives:", updatedOnes, updatedCount),
    ]
      .join("\n")
      .trimEnd();
    return { text, newCount, updatedCount };
  }

  async sendDigest(): Promise<void> {
    const digest = await this.buildDigest();
    if (digest.newCount === 0 && digest.updatedCount === 0) {
      this.logger.log("Nothing to report this week — skipping digest send.");
      return;
    }

    const channel = this.config.get<string>("NOTIFICATIONS_CHANNEL");
    if (channel === "webhook") {
      await this.sendWebhook(digest.text);
    } else if (channel === "email") {
      await this.sendEmail(digest.text);
    } else {
      this.logger.warn(
        "NOTIFICATIONS_CHANNEL not set to 'email' or 'webhook' — digest built but not sent.",
      );
    }
  }

  private async sendWebhook(text: string): Promise<void> {
    const url = this.config.get<string>("NOTIFICATIONS_WEBHOOK_URL");
    if (!url) {
      this.logger.warn("NOTIFICATIONS_WEBHOOK_URL missing — cannot send webhook digest.");
      return;
    }
    // Slack/Matrix-compatible incoming-webhook shape: {"text": "..."}
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      // fetch only rejects on network errors — surface HTTP failures too, so
      // the job is marked failed instead of silently "succeeding".
      throw new Error(`Digest webhook responded ${res.status} ${res.statusText}`);
    }
  }

  private async sendEmail(text: string): Promise<void> {
    const to = this.config.get<string>("NOTIFICATIONS_EMAIL_TO");
    if (!this.mailer.configured || !to) {
      this.logger.warn("SMTP_HOST/NOTIFICATIONS_EMAIL_TO missing — cannot send email digest.");
      return;
    }
    await this.mailer.send({ to, subject: "Scry weekly digest", text });
  }
}
