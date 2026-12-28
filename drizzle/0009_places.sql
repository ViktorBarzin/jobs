CREATE TABLE "place_names" (
	"key" text NOT NULL,
	"place_id" varchar(24) NOT NULL,
	CONSTRAINT "place_names_key_place_id_pk" PRIMARY KEY("key","place_id")
);
--> statement-breakpoint
CREATE TABLE "places" (
	"id" varchar(24) PRIMARY KEY NOT NULL,
	"kind" varchar(8) NOT NULL,
	"name" text NOT NULL,
	"label" text NOT NULL,
	"country_code" char(2),
	"admin1" varchar(20),
	"admin1_name" text,
	"continent" char(2),
	"regions" text[] DEFAULT '{}'::text[] NOT NULL,
	"population" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "target_places" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "place_ids" text[];--> statement-breakpoint
ALTER TABLE "place_names" ADD CONSTRAINT "place_names_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "place_names_key_prefix_idx" ON "place_names" USING btree ("key" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "roles_place_ids_idx" ON "roles" USING gin ("place_ids");--> statement-breakpoint
CREATE INDEX "roles_unmatched_places_idx" ON "roles" USING btree ("id") WHERE "roles"."place_ids" is null;