import { readFileSync } from "node:fs";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as RepositoryModule from "@/server/features/audit/repositories/AuditScheduleRepository";
import type * as ServiceModule from "./AuditScheduleService";

// The service and repository over the shipped D1 migration in in-memory
// SQLite. Only the start-URL policy (a DNS-over-HTTPS lookup) is stubbed.

vi.mock("cloudflare:workers", () => ({ env: { DATABASE_PROVIDER: "d1" } }));
vi.mock("@/server/lib/audit/url-policy", () => ({
  normalizeAndValidateStartUrl: async (url: string) => url,
}));

let client: Client;
let Repo: typeof RepositoryModule.AuditScheduleRepository;
let Service: typeof ServiceModule;

beforeAll(async () => {
  client = createClient({ url: "file::memory:" });
  const testDb = drizzle(client);
  vi.doMock("@/db", () => ({ db: testDb }));
  const migration = readFileSync(
    "drizzle/0050_competitor_priority_audit_schedules.sql",
    "utf8",
  );
  await client.executeMultiple(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, archived_at TEXT
    );
    CREATE TABLE project_competitors (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, domain TEXT NOT NULL
    );
    INSERT INTO projects (id, organization_id, archived_at) VALUES
      ('p1', 'o1', NULL), ('p2', 'o1', NULL), ('p3', 'o1', '2026-11-01');
    ${migration.replaceAll("--> statement-breakpoint", "")}
  `);
  // Dynamic import after doMock so the repository binds to the test DB.
  Repo = (
    await import("@/server/features/audit/repositories/AuditScheduleRepository")
  ).AuditScheduleRepository;
  Service = await import("./AuditScheduleService");
});

afterAll(() => client.close());

beforeEach(async () => {
  await client.execute("DELETE FROM audit_schedules");
});

const NOV_30 = new Date("2026-11-30T18:00:00Z");

describe("nextAuditRunAt", () => {
  it("is the 3rd at 09:00 UTC for monthly and Wednesday 09:00 UTC for weekly", () => {
    expect(Service.nextAuditRunAt("monthly", NOV_30)).toBe(
      "2026-12-03T09:00:00.000Z",
    );
    expect(
      Service.nextAuditRunAt("monthly", new Date("2026-12-03T09:00:00Z")),
    ).toBe("2027-01-03T09:00:00.000Z");
    // Monday Nov 30 -> Wednesday Dec 2; a Wednesday slot moves a week on.
    expect(Service.nextAuditRunAt("weekly", NOV_30)).toBe(
      "2026-12-02T09:00:00.000Z",
    );
    expect(
      Service.nextAuditRunAt("weekly", new Date("2026-12-02T09:00:00Z")),
    ).toBe("2026-12-09T09:00:00.000Z");
  });
});

describe("AuditScheduleService.setSchedule", () => {
  it("defaults to a monthly crawl of the project domain and keeps the pending run on re-save", async () => {
    const created = await Service.AuditScheduleService.setSchedule({
      projectId: "p1",
      projectDomain: "loderx.com",
      maxPages: 500,
      now: NOV_30,
    });
    expect(created).toMatchObject({
      scheduleInterval: "monthly",
      startUrl: "https://loderx.com",
      maxPages: 500,
      runLighthouse: false,
      nextRunAt: "2026-12-03T09:00:00.000Z",
    });

    const resaved = await Service.AuditScheduleService.setSchedule({
      projectId: "p1",
      projectDomain: "loderx.com",
      runLighthouse: true,
      now: new Date("2026-12-01T00:00:00Z"),
    });
    expect(resaved).toMatchObject({
      id: created.id,
      maxPages: 500,
      runLighthouse: true,
      nextRunAt: "2026-12-03T09:00:00.000Z",
    });

    const paused = await Service.AuditScheduleService.setSchedule({
      projectId: "p1",
      projectDomain: "loderx.com",
      interval: "off",
    });
    expect(paused).toMatchObject({ scheduleInterval: "off", nextRunAt: null });
  });

  it("refuses a project without a domain or start URL", async () => {
    await expect(
      Service.AuditScheduleService.setSchedule({
        projectId: "p1",
        projectDomain: null,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("AuditScheduleRepository due + claim", () => {
  it("finds only enabled, due schedules of live projects, and claims each once", async () => {
    const base = {
      startUrl: "https://a.com",
      maxPages: 100,
      runLighthouse: false,
    };
    const due = await Repo.upsertSchedule({
      ...base,
      projectId: "p1",
      scheduleInterval: "monthly",
      nextRunAt: "2026-12-03T09:00:00.000Z",
    });
    await Repo.upsertSchedule({
      ...base,
      projectId: "p2",
      scheduleInterval: "off",
      nextRunAt: "2026-12-01T00:00:00.000Z",
    });
    await Repo.upsertSchedule({
      ...base,
      projectId: "p3",
      scheduleInterval: "weekly",
      nextRunAt: "2026-12-01T00:00:00.000Z",
    });

    const rows = await Repo.getDueSchedules("2026-12-03T09:05:00.000Z", 5);
    expect(rows).toEqual([
      expect.objectContaining({ id: due.id, organizationId: "o1" }),
    ]);
    expect(await Repo.getDueSchedules("2026-12-03T08:59:00.000Z", 5)).toEqual(
      [],
    );

    const claim = {
      scheduleId: due.id,
      observedNextRunAt: "2026-12-03T09:00:00.000Z",
      leaseUntil: "2026-12-03T09:20:00.000Z",
    };
    expect(await Repo.claimDueSchedule(claim)).toBe(true);
    expect(await Repo.claimDueSchedule(claim)).toBe(false);
  });
});
