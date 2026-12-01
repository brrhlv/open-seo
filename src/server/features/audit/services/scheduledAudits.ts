import { AuditScheduleRepository } from "@/server/features/audit/repositories/AuditScheduleRepository";
import {
  isAuditSlot,
  nextAuditRunAt,
} from "@/server/features/audit/services/AuditScheduleService";
import { AuditService } from "@/server/features/audit/services/AuditService";

// PAI-284: start recurring site audits. Starting one is a handful of
// subrequests (redirect probe, DB writes, Workflow create); the crawl itself
// runs in SITE_AUDIT_WORKFLOW, outside this tick. One start per tick keeps the
// shared */5 invocation under Workers Free's 50-subrequest cap; other due
// schedules wait for the next tick.
const AUDITS_PER_TICK = 1;
const MINUTE_MS = 60_000;
// A claimed schedule is held this long, so an overlapping tick skips it and a
// tick that dies before the start leaves it due again once the lease lapses.
const LEASE_MS = 15 * MINUTE_MS;
// A failed slot run retries once, an hour later; a failed retry waits for the
// next slot.
const RETRY_MS = 60 * MINUTE_MS;
// Runs last in the tick. When the earlier loops already used this much of it,
// skip: the schedule stays due for the next tick.
const MAX_TICK_ELAPSED_MS = 3 * MINUTE_MS;

/** Cron body: start at most AUDITS_PER_TICK due scheduled audits. */
export async function runScheduledAudits(
  now = new Date(),
  tickStartedAtMs = Date.now(),
) {
  const elapsed = Date.now() - tickStartedAtMs;
  if (elapsed > MAX_TICK_ELAPSED_MS) {
    console.log({ event: "scheduled_audit_deferred", elapsedMs: elapsed });
    return;
  }
  const stamp = now.toISOString();
  const due = await AuditScheduleRepository.getDueSchedules(
    stamp,
    AUDITS_PER_TICK,
  );
  if (due.length === 0) return;

  let started = 0;
  let concurrentChangeSkips = 0;
  let errors = 0;
  for (const schedule of due) {
    // Unreachable: the due query filters out "off" and null next_run_at.
    if (schedule.scheduleInterval === "off" || !schedule.nextRunAt) continue;
    const interval = schedule.scheduleInterval;

    const claimed = await AuditScheduleRepository.claimDueSchedule({
      scheduleId: schedule.id,
      observedNextRunAt: schedule.nextRunAt,
      leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
    });
    if (!claimed) {
      concurrentChangeSkips++;
      continue;
    }

    const billingCustomer = {
      userId: "system",
      userEmail: "system@openseo.so",
      organizationId: schedule.organizationId,
      projectId: schedule.projectId,
    };
    try {
      const limitTier =
        await AuditService.resolveAuditLimitTier(billingCustomer);
      const { auditId } = await AuditService.startAudit({
        actorUserId: "system",
        billingCustomer,
        projectId: schedule.projectId,
        startUrl: schedule.startUrl,
        maxPages: schedule.maxPages,
        lighthouseStrategy: schedule.runLighthouse ? "auto" : "none",
        limitTier,
      });
      started++;
      await AuditScheduleRepository.updateSchedule(schedule.id, {
        lastRunAt: stamp,
        lastAuditId: auditId,
        lastError: null,
        nextRunAt: nextAuditRunAt(interval, now),
      });
    } catch (err) {
      errors++;
      console.error(
        `[cron] Scheduled audit failed to start for project ${schedule.projectId}:`,
        err,
      );
      await AuditScheduleRepository.updateSchedule(schedule.id, {
        lastError: err instanceof Error ? err.message : String(err),
        nextRunAt: isAuditSlot(interval, schedule.nextRunAt)
          ? new Date(now.getTime() + RETRY_MS).toISOString()
          : nextAuditRunAt(interval, now),
      }).catch((writeErr: unknown) => {
        console.error(
          `[cron] Could not record the scheduled audit failure for ${schedule.id}:`,
          writeErr,
        );
      });
    }
  }

  (errors > 0 ? console.error : console.log)({
    event: "scheduled_audit_tick",
    candidates: due.length,
    started,
    concurrentChangeSkips,
    errors,
  });
}
