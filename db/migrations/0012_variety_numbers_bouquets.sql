ALTER TABLE "orders" ADD COLUMN "bouquets" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "bouquet_price" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "number" integer;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_number_unique" UNIQUE("number");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_bouquets" CHECK (("orders"."bouquets" is null and "orders"."bouquet_price" is null) or ("orders"."bouquets" >= 1 and "orders"."bouquet_price" >= 0));--> statement-breakpoint
-- The PDF catalog's numbers (01 Barre Alta … 28 Icoon), one product per variety since 12.12.2026; one product per name, on sale first
UPDATE "products" p SET "number" = v.n
FROM (VALUES (1, 'Barre Alta'), (2, 'First Class'), (3, 'Gabriella'), (4, 'Light Pink Prince'), (5, 'Memphis'), (6, 'Pink Twist'), (7, 'Sissi'),
  (8, 'Tresor'), (9, 'Strong Love'), (10, 'First Star'), (11, 'Body Builder'), (12, 'Hennie van der Most'), (13, 'Roman Empire'), (14, 'Polar Bear'),
  (15, 'Mrs. Medvedeva'), (16, 'Strong Gold'), (17, 'Novi Sun'), (18, 'Fun For Two'), (19, 'Cheers'), (20, 'Bullit'), (21, 'Mosni'), (22, 'Fortress'),
  (23, 'Argos'), (24, 'Delta Storm'), (25, 'Avant Garde'), (26, 'Columbus'), (27, 'Mariage'), (28, 'Icoon')) AS v(n, name)
WHERE p."id" = (SELECT x."id" FROM "products" x WHERE x."line" = 'tulpan' AND lower(trim(x."name")) = lower(v.name) ORDER BY x."is_active" DESC, x."created_at" LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM "products" y WHERE y."number" = v.n);
