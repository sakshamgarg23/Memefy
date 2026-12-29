CREATE TABLE "comment_likes" (
	"comment" uuid NOT NULL,
	"account" uuid NOT NULL,
	CONSTRAINT "comment_likes_comment_account_pk" PRIMARY KEY("comment","account")
);
--> statement-breakpoint
CREATE TABLE "username_pool" (
	"key" varchar(28) PRIMARY KEY NOT NULL,
	"handle" varchar(28) NOT NULL,
	"reserved_for" uuid,
	"claimed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "username_pool_normalized" CHECK ("username_pool"."key" = lower("username_pool"."handle"))
);
--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_handle_unique";--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "login_id" varchar(40);--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "author_account" uuid;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "author_account" uuid;--> statement-breakpoint
ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_comment_comments_id_fk" FOREIGN KEY ("comment") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_account_accounts_id_fk" FOREIGN KEY ("account") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "username_pool" ADD CONSTRAINT "username_pool_reserved_for_accounts_id_fk" FOREIGN KEY ("reserved_for") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_account_accounts_id_fk" FOREIGN KEY ("author_account") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_author_account_accounts_id_fk" FOREIGN KEY ("author_account") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_handle_lower" ON "accounts" USING btree (lower("handle"));--> statement-breakpoint
CREATE INDEX "comments_author_account" ON "comments" USING btree ("author_account");--> statement-breakpoint
CREATE INDEX "posts_author_account" ON "posts" USING btree ("author_account","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."published" and "posts"."hidden_at" is null;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_login_id_unique" UNIQUE("login_id");
--> statement-breakpoint
UPDATE "accounts" SET "login_id" = lower("handle") WHERE "login_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "login_id" SET NOT NULL;
--> statement-breakpoint
INSERT INTO "username_pool" ("key", "handle", "reserved_for", "claimed")
SELECT lower("handle"), "handle", "id", true FROM "accounts" ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
UPDATE "posts" p SET "author_account" = j."owner" FROM "media_jobs" j WHERE p."id" = j."post" AND j."owner" IS NOT NULL;
