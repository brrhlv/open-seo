import { beforeEach, describe, expect, it, vi } from "vitest";
import { runScheduledAudits } from "./scheduledAudits";

const mocks = vi.hoisted(() => ({
  getDueSchedules: vi.fn(),
  claimDueSchedule: vi.fn(),
  updateSchedule: vi.fn(),
  resolveAuditLimitTier: vi.fn(),
  startAudit: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/features/audit/repositories/AuditScheduleRepository", () => ({
  AuditScheduleRepository: {
    getDueSchedules: mocks.getDueSchedules,
    claimDueSchedule: mocks.claimDueSchedule,
    updateSchedule: mocks.updateSchedule,
  },
}));
vi.mock("@/server/features/audit/services/AuditService", () => ({
  AuditService: {
    resolveAuditLimitTier: mocks.resolveAuditLimitTier,
    startAudit: mocks.startAudit,
  },
}));

const SLOT = new Date("2026-12-03T09:00:00Z");
const due = {
  id: "sched-1",
  projectId: "proj-1",
  scheduleInterval: "monthly" as const,
  startUrl: "https://loderx.com",
  maxPages: 500,
  runLighthouse: false,
  nextRunAt: SLOT.toISOString(),
  organizationId: "org-1",
};

describe("runScheduledAudits", () => {
  beforeEach(() => {
    mocks.getDueSchedules.mockResolvedValue([due]);
    mocks.claimDueSchedule.mockResolvedValue(true);
    mocks.resolveAuditLimitTier.mockResolvedValue("self_hosted");
    mocks.startAudit.mockResolvedValue({ auditId: "audit-1" });
    mocks.updateSchedule.mockResolvedValue(undefined);
  });

  it("leases one due schedule, starts its audit and moves it to the next slot", async () => {
    await runScheduledAudits(SLOT);

    expect(mocks.getDueSchedules).toHaveBeenCalledWith(SLOT.toISOString(), 1);
    expect(mocks.claimDueSchedule).toHaveBeenCalledWith({
      scheduleId: "sched-1",
      observedNextRunAt: due.nextRunAt,
      leaseUntil: "2026-12-03T09:15:00.000Z",
    });
    expect(mocks.startAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "system",
        projectId: "proj-1",
        startUrl: "https://loderx.com",
        maxPages: 500,
        lighthouseStrategy: "none",
        limitTier: "self_hosted",
      }),
    );
    expect(mocks.updateSchedule).toHaveBeenCalledWith("sched-1", {
      lastRunAt: SLOT.toISOString(),
      lastAuditId: "audit-1",
      lastError: null,
      nextRunAt: "2027-01-03T09:00:00.000Z",
    });
  });

  it("skips a schedule another tick already claimed", async () => {
    mocks.claimDueSchedule.mockResolvedValue(false);
    await runScheduledAudits(SLOT);
    expect(mocks.startAudit).not.toHaveBeenCalled();
  });

  it("retries a failed slot run once, an hour later", async () => {
    mocks.startAudit.mockRejectedValue(new Error("Workflows down"));
    await runScheduledAudits(SLOT);
    expect(mocks.updateSchedule).toHaveBeenCalledWith("sched-1", {
      lastError: "Workflows down",
      nextRunAt: "2026-12-03T10:00:00.000Z",
    });
  });

  it("waits for the next slot when the retry fails too", async () => {
    const retryAt = new Date("2026-12-03T10:00:00Z");
    mocks.getDueSchedules.mockResolvedValue([
      { ...due, nextRunAt: retryAt.toISOString() },
    ]);
    mocks.startAudit.mockRejectedValue(new Error("Workflows down"));
    await runScheduledAudits(retryAt);
    expect(mocks.updateSchedule).toHaveBeenCalledWith("sched-1", {
      lastError: "Workflows down",
      nextRunAt: "2027-01-03T09:00:00.000Z",
    });
  });

  it("starts nothing when the earlier cron loops used most of the tick", async () => {
    await runScheduledAudits(SLOT, Date.now() - 4 * 60_000);
    expect(mocks.getDueSchedules).not.toHaveBeenCalled();
  });
});
