CREATE TABLE "categories" (
	"id" varchar(48) PRIMARY KEY NOT NULL,
	"name" varchar(80) NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"display_order" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "categories_id_format" CHECK ("categories"."id" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "categories_name_nonempty" CHECK (length(trim("categories"."name")) > 0),
	CONSTRAINT "categories_display_order_nonnegative" CHECK ("categories"."display_order" >= 0)
);
--> statement-breakpoint
INSERT INTO "categories" ("id", "name", "description", "display_order") VALUES
	('reactions', 'Reactions', 'For when a picture says it better.', 10),
	('animals', 'Animals', 'Pets, wildlife, and their questionable decisions.', 20),
	('work-school', 'Work & school', 'Deadlines, group projects, and meetings that could’ve been emails.', 30),
	('relatable', 'Relatable', 'The little things that happen to all of us.', 40);
