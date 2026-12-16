ALTER TYPE "public"."client_type" ADD VALUE 'corporate' BEFORE 'private';--> statement-breakpoint
ALTER TYPE "public"."client_type" ADD VALUE 'greenhouse' BEFORE 'private';--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "lead_closed_at" timestamp with time zone;