ALTER TABLE "orders" ADD COLUMN "comment_waybill" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "agreed_classic" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "agreed_double" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_agreed" CHECK ("orders"."agreed_classic" > 0 and "orders"."agreed_double" > 0);