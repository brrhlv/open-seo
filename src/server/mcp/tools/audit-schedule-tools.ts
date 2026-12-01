import { z } from "zod";
import type { AuditSchedule } from "@/server/features/audit/repositories/AuditScheduleRepository";
import {
  AUDIT_SCHEDULE_INTERVALS,
  AuditScheduleService,
} from "@/server/features/audit/services/AuditScheduleService";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import {
  looseObjectOutputSchema,
  optionalMetaOutputSchema,
} from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";

// PAI-284: the project's recurring site audit. The */5 cron starts due runs
// (scheduledAudits.ts); these tools only read and write the schedule.

function describeSchedule(schedule: AuditSchedule | null): string {
  if (!schedule) {
    return "No audit schedule for this project. Create one with set_audit_schedule.";
  }
  const cadence =
    schedule.scheduleInterval === "off"
      ? "off"
      : `${schedule.scheduleInterval}, next run ${schedule.nextRunAt ?? "not set"}`;
  return [
    `Audit schedule: ${cadence}. Crawls ${schedule.startUrl}, up to ${schedule.maxPages} pages, Lighthouse ${schedule.runLighthouse ? "on" : "off"}.`,
    `Last run: ${schedule.lastRunAt ? `${schedule.lastRunAt} (audit ${schedule.lastAuditId ?? "?"})` : "never"}.`,
    schedule.lastError ? `Last error: ${schedule.lastError}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const scheduleOutputSchema = z
  .object({
    schedule: looseObjectOutputSchema.nullable(),
    ...optionalMetaOutputSchema,
  })
  .passthrough();

const getScheduleInputSchema = { projectId: projectIdSchema } as const;

export const getAuditScheduleTool = {
  name: "get_audit_schedule",
  config: {
    title: "Get site audit schedule",
    description:
      "Read the project's recurring site audit: cadence (off / weekly / monthly), start URL, page budget, Lighthouse setting, next run, and the last run's audit id and error. Free. Read the audits themselves with get_audit_status and get_audit_issues.",
    inputSchema: getScheduleInputSchema,
    outputSchema: scheduleOutputSchema,
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(
    async (
      args: z.infer<z.ZodObject<typeof getScheduleInputSchema>>,
      context,
    ) => {
      const schedule = await AuditScheduleService.getSchedule(args.projectId);
      return mcpResponse({
        text: describeSchedule(schedule),
        meta: buildProjectMeta(
          context,
          args.projectId,
          `/p/${args.projectId}/audit`,
        ),
        structuredContent: { schedule },
      });
    },
  ),
};

const setScheduleInputSchema = {
  projectId: projectIdSchema,
  interval: z
    .enum(AUDIT_SCHEDULE_INTERVALS)
    .optional()
    .describe(
      "monthly (default) runs on the 3rd at 09:00 UTC, weekly on Wednesdays at 09:00 UTC, off pauses the schedule.",
    ),
  startUrl: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe("Start URL to crawl. Defaults to the project's domain."),
  maxPages: z
    .number()
    .int()
    .min(10)
    .max(10_000)
    .optional()
    .describe("Page budget for each run (default 100)."),
  runLighthouse: z
    .boolean()
    .optional()
    .describe(
      "Run Lighthouse on a sample of up to 10 pages each run (default false).",
    ),
} as const;

export const setAuditScheduleTool = {
  name: "set_audit_schedule",
  config: {
    title: "Set site audit schedule",
    description:
      "Create or update the project's recurring site audit (one per project; omitted fields keep their stored values). Free; starts no audit now (use run_site_audit for that). Each scheduled run is a normal site audit and counts toward the account's audit capacity. Call get_audit_schedule first to see the current schedule.",
    inputSchema: setScheduleInputSchema,
    outputSchema: scheduleOutputSchema,
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(
    async (
      args: z.infer<z.ZodObject<typeof setScheduleInputSchema>>,
      context,
    ) => {
      const schedule = await AuditScheduleService.setSchedule({
        ...args,
        projectDomain: context.project.domain,
      });
      return mcpResponse({
        text: `Saved. ${describeSchedule(schedule)} No audit was started now.`,
        meta: buildProjectMeta(
          context,
          args.projectId,
          `/p/${args.projectId}/audit`,
        ),
        structuredContent: { schedule },
      });
    },
  ),
};
