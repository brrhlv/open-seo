import { and, asc, eq, isNull, lte, ne } from "drizzle-orm";
import { db } from "@/db";
import { auditSchedules, projects } from "@/db/schema";

// PAI-284: the per-project recurring site audit. One row per project.

export type AuditSchedule = typeof auditSchedules.$inferSelect;

async function getScheduleForProject(
  projectId: string,
): Promise<AuditSchedule | null> {
  const rows = await db
    .select()
    .from(auditSchedules)
    .where(eq(auditSchedules.projectId, projectId))
    .limit(1);
  return rows[0] ?? null;
}

type ScheduleValues = Pick<
  AuditSchedule,
  | "projectId"
  | "scheduleInterval"
  | "startUrl"
  | "maxPages"
  | "runLighthouse"
  | "nextRunAt"
>;

/** One schedule per project: a second write updates the existing row. */
async function upsertSchedule(values: ScheduleValues): Promise<AuditSchedule> {
  const { projectId: _projectId, ...set } = values;
  const [row] = await db
    .insert(auditSchedules)
    .values({ id: crypto.randomUUID(), ...values })
    .onConflictDoUpdate({ target: auditSchedules.projectId, set })
    .returning();
  if (!row) throw new Error("Failed to upsert audit_schedule");
  return row;
}

/** Enabled schedules whose next run is due, oldest first. */
async function getDueSchedules(nowIso: string, limit: number) {
  return db
    .select({
      id: auditSchedules.id,
      projectId: auditSchedules.projectId,
      scheduleInterval: auditSchedules.scheduleInterval,
      startUrl: auditSchedules.startUrl,
      maxPages: auditSchedules.maxPages,
      runLighthouse: auditSchedules.runLighthouse,
      nextRunAt: auditSchedules.nextRunAt,
      organizationId: projects.organizationId,
    })
    .from(auditSchedules)
    .innerJoin(projects, eq(auditSchedules.projectId, projects.id))
    .where(
      and(
        ne(auditSchedules.scheduleInterval, "off"),
        lte(auditSchedules.nextRunAt, nowIso),
        isNull(projects.archivedAt),
      ),
    )
    .orderBy(asc(auditSchedules.nextRunAt), asc(auditSchedules.id))
    .limit(limit);
}

/**
 * Compare-and-set next_run_at to a short lease, so an overlapping tick skips
 * the schedule and a tick that dies mid-start leaves it due again once the
 * lease lapses. Returns false when another writer moved it first.
 */
async function claimDueSchedule(input: {
  scheduleId: string;
  observedNextRunAt: string;
  leaseUntil: string;
}): Promise<boolean> {
  const claimed = await db
    .update(auditSchedules)
    .set({ nextRunAt: input.leaseUntil })
    .where(
      and(
        eq(auditSchedules.id, input.scheduleId),
        ne(auditSchedules.scheduleInterval, "off"),
        eq(auditSchedules.nextRunAt, input.observedNextRunAt),
      ),
    )
    .returning({ id: auditSchedules.id });
  return claimed.length > 0;
}

async function updateSchedule(
  scheduleId: string,
  values: Partial<
    Pick<AuditSchedule, "lastRunAt" | "lastAuditId" | "lastError" | "nextRunAt">
  >,
): Promise<void> {
  await db
    .update(auditSchedules)
    .set(values)
    .where(eq(auditSchedules.id, scheduleId));
}

export const AuditScheduleRepository = {
  getScheduleForProject,
  upsertSchedule,
  getDueSchedules,
  claimDueSchedule,
  updateSchedule,
};
