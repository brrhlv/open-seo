CREATE TABLE "audit_schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"schedule_interval" text DEFAULT 'monthly' NOT NULL,
	"start_url" text NOT NULL,
	"max_pages" integer NOT NULL,
	"run_lighthouse" boolean DEFAULT false NOT NULL,
	"next_run_at" text,
	"last_run_at" text,
	"last_audit_id" text,
	"last_error" text,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_competitors" ADD COLUMN "priority" integer;--> statement-breakpoint
ALTER TABLE "audit_schedules" ADD CONSTRAINT "audit_schedules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_schedules_project_idx" ON "audit_schedules" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "audit_schedules_due_idx" ON "audit_schedules" USING btree ("schedule_interval","next_run_at");