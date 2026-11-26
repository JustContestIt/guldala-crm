-- The grid by the order's size instead of type × prepayment band (Tatiana 27.11.2026): the old rows can't be carried over,
-- order lines keep their prices (price_rule_id → null); the new grid is typed on «Сетка цен» or by scripts/haakman-2027.ts
DELETE FROM "price_rules";--> statement-breakpoint
ALTER TABLE "price_rules" DROP CONSTRAINT "price_rules_pct";--> statement-breakpoint
ALTER TABLE "price_rules" ADD COLUMN "min_stems" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "price_rules" DROP COLUMN "tulip_type";--> statement-breakpoint
ALTER TABLE "price_rules" DROP COLUMN "prepayment_min_pct";--> statement-breakpoint
ALTER TABLE "price_rules" DROP COLUMN "prepayment_max_pct";--> statement-breakpoint
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_stems" CHECK ("price_rules"."min_stems" > 0);
