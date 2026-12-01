import {
  AuditScheduleRepository,
  type AuditSchedule,
} from "@/server/features/audit/repositories/AuditScheduleRepository";
import { clampAuditMaxPages } from "@/server/features/audit/services/audit-capacity";
import { AppError } from "@/server/lib/errors";
import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";

// PAI-284: recurring site audits. The */5 cron (scheduledAudits.ts) starts the
// due ones; this module owns the schedule's shape and its slots.

export const AUDIT_SCHEDULE_INTERVALS = ["off", "weekly", "monthly"] as const;
type AuditScheduleInterval = (typeof AUDIT_SCHEDULE_INTERVALS)[number];

// A scheduled audit is a full-site check, so its default budget is above
// run_site_audit's 50-page default.
const DEFAULT_SCHEDULED_MAX_PAGES = 100;

const SLOT_HOUR_UTC = 9;
// Monthly runs on the 3rd, after AI visibility (the 1st) and the Maps grids
// (the 2nd); weekly runs on Wednesdays. Both at 09:00 UTC.
const MONTHLY_SLOT_DAY = 3;
const WEEKLY_SLOT_WEEKDAY = 3;

/** The first slot strictly after `now`. */
export function nextAuditRunAt(
  interval: Exclude<AuditScheduleInterval, "off">,
  now: Date,
): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  if (interval === "monthly") {
    const thisMonth = new Date(
      Date.UTC(year, month, MONTHLY_SLOT_DAY, SLOT_HOUR_UTC),
    );
    return (
      thisMonth.getTime() > now.getTime()
        ? thisMonth
        : new Date(Date.UTC(year, month + 1, MONTHLY_SLOT_DAY, SLOT_HOUR_UTC))
    ).toISOString();
  }
  const next = new Date(Date.UTC(year, month, now.getUTCDate(), SLOT_HOUR_UTC));
  next.setUTCDate(
    next.getUTCDate() + ((WEEKLY_SLOT_WEEKDAY - next.getUTCDay() + 7) % 7),
  );
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 7);
  return next.toISOString();
}

/** Whether `iso` is a regular slot (else it is a retry or an expired lease). */
export function isAuditSlot(
  interval: Exclude<AuditScheduleInterval, "off">,
  iso: string,
): boolean {
  const at = new Date(iso);
  return nextAuditRunAt(interval, new Date(at.getTime() - 1)) === iso;
}

async function getSchedule(projectId: string): Promise<AuditSchedule | null> {
  return AuditScheduleRepository.getScheduleForProject(projectId);
}

/** Create or update the project's schedule; omitted fields keep their value. */
async function setSchedule(input: {
  projectId: string;
  projectDomain: string | null;
  interval?: AuditScheduleInterval;
  startUrl?: string;
  maxPages?: number;
  runLighthouse?: boolean;
  now?: Date;
}): Promise<AuditSchedule> {
  const existing = await AuditScheduleRepository.getScheduleForProject(
    input.projectId,
  );
  const rawStartUrl =
    input.startUrl ??
    existing?.startUrl ??
    (input.projectDomain ? `https://${input.projectDomain}` : null);
  if (!rawStartUrl) {
    throw new AppError(
      "VALIDATION_ERROR",
      "This project has no domain. Pass startUrl.",
    );
  }
  // Same policy run_site_audit applies, checked now so a bad URL fails here
  // instead of on every scheduled run.
  const startUrl =
    input.startUrl === undefined && existing
      ? existing.startUrl
      : await normalizeAndValidateStartUrl(rawStartUrl);

  const scheduleInterval =
    input.interval ?? existing?.scheduleInterval ?? "monthly";
  // Keep the pending run when the cadence is unchanged, so re-saving the same
  // schedule (or editing maxPages) does not push it back.
  const keepAnchor =
    existing?.scheduleInterval === scheduleInterval && existing.nextRunAt;
  return AuditScheduleRepository.upsertSchedule({
    projectId: input.projectId,
    scheduleInterval,
    startUrl,
    maxPages: clampAuditMaxPages(
      input.maxPages ?? existing?.maxPages ?? DEFAULT_SCHEDULED_MAX_PAGES,
    ),
    runLighthouse: input.runLighthouse ?? existing?.runLighthouse ?? false,
    nextRunAt:
      scheduleInterval === "off"
        ? null
        : keepAnchor ||
          nextAuditRunAt(scheduleInterval, input.now ?? new Date()),
  });
}

export const AuditScheduleService = { getSchedule, setSchedule };
