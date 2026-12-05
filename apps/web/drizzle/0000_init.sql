CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"label" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"source" text NOT NULL,
	"world" text,
	"model" text NOT NULL,
	"git_sha" text,
	"branch" text,
	"pr_number" integer,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"phase" text,
	"score" integer,
	"stars" integer,
	"valid" boolean,
	"category_scores" jsonb,
	"scorecard" jsonb,
	"cost_usd" numeric(12, 6),
	"cache_hit_rate" real,
	"trials_total" integer,
	"events_count" integer,
	"featured" boolean DEFAULT false NOT NULL,
	"label" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "counterexamples" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" uuid,
	"campaign_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"world" text,
	"invariant_id" text NOT NULL,
	"seed" integer NOT NULL,
	"minimal_schedule" jsonb NOT NULL,
	"original_schedule" jsonb,
	"original_size" integer NOT NULL,
	"repro_rate" real NOT NULL,
	"repro_runs" integer,
	"shrink_evaluations" integer,
	"status" text DEFAULT 'open' NOT NULL,
	"story" text,
	"trial_id" text,
	"trace" jsonb,
	"first_seen_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hardenings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"iterations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_policy" jsonb,
	"candidate_policy" jsonb,
	"before" jsonb,
	"after" jsonb,
	"verdict" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosted_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ip_hash" text NOT NULL,
	"user_id" uuid,
	"campaign_id" uuid,
	"cost_usd" numeric(12, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leaderboard_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world" text NOT NULL,
	"model" text NOT NULL,
	"policy" text NOT NULL,
	"score" integer NOT NULL,
	"pass_k" real NOT NULL,
	"ci_low" real NOT NULL,
	"ci_high" real NOT NULL,
	"n" integer NOT NULL,
	"campaign_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"public" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "trials" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" uuid NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"scenario_id" text,
	"schedule" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"schedule_hash" text,
	"seed" integer NOT NULL,
	"outcome" text NOT NULL,
	"invariant_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trace" jsonb,
	"initial_state" jsonb,
	"final_state" jsonb,
	"final_text" text,
	"coverage" integer,
	"steps" integer,
	"replayed_steps" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" numeric(12, 6),
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "twins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"server_name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"code" text,
	"conformance" jsonb,
	"mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"github_id" text NOT NULL,
	"login" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_github_id_unique" UNIQUE("github_id")
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counterexamples" ADD CONSTRAINT "counterexamples_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "counterexamples" ADD CONSTRAINT "counterexamples_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hardenings" ADD CONSTRAINT "hardenings_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_runs" ADD CONSTRAINT "hosted_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosted_runs" ADD CONSTRAINT "hosted_runs_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaderboard_entries" ADD CONSTRAINT "leaderboard_entries_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trials" ADD CONSTRAINT "trials_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "twins" ADD CONSTRAINT "twins_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaigns_project_created_idx" ON "campaigns" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "campaigns_project_branch_idx" ON "campaigns" USING btree ("project_id","branch");--> statement-breakpoint
CREATE UNIQUE INDEX "counterexamples_project_fingerprint_uq" ON "counterexamples" USING btree ("project_id","fingerprint");--> statement-breakpoint
CREATE INDEX "counterexamples_campaign_idx" ON "counterexamples" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "hardenings_campaign_idx" ON "hardenings" USING btree ("campaign_id");--> statement-breakpoint
CREATE INDEX "hosted_runs_ip_created_idx" ON "hosted_runs" USING btree ("ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "leaderboard_world_model_idx" ON "leaderboard_entries" USING btree ("world","model");--> statement-breakpoint
CREATE INDEX "trials_campaign_kind_idx" ON "trials" USING btree ("campaign_id","kind");