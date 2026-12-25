import { boolean, pgTable, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { userRoleEnum } from "./enums";
import { teams } from "./team";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    // Who this is at the identity provider (its "iss" and "sub"), set on the
    // first sign-in. This, not the email, is what later sign-ins match on.
    oidcIssuer: text("oidc_issuer"),
    oidcSubject: text("oidc_subject"),
    // Present once the identity comes through OIDC claims; never typed by hand.
    employeeId: text("employee_id"),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    role: userRoleEnum("role").notNull().default("member"),
    // Runs their team in Scry: approves people who ask to join, removes
    // members, edits the team's initiatives and sees the team's audit log.
    teamAdmin: boolean("team_admin").notNull().default(false),
    // When they finished or skipped the product tour; null shows it on next visit.
    tourSeenAt: timestamp("tour_seen_at", { withTimezone: true }),
    // Also email them what lands in their inbox (when the install can send email).
    emailNotifications: boolean("email_notifications").notNull().default(false),
    // Set when an admin cuts them off; they can't sign in or use a token.
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    // Sessions issued before this don't count (deactivating or resetting access).
    sessionsValidFrom: timestamp("sessions_valid_from", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_oidc_identity").on(t.oidcIssuer, t.oidcSubject)],
);

export const usersRelations = relations(users, ({ one }) => ({
  team: one(teams, { fields: [users.teamId], references: [teams.id] }),
}));
