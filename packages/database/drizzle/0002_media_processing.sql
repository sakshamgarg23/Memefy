CREATE TABLE "media_jobs" (
	"post" varchar(96) PRIMARY KEY NOT NULL,
	"owner" uuid,
	"source" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" bigint NOT NULL,
	"claim" uuid,
	CONSTRAINT "media_jobs_status" CHECK ("media_jobs"."status" in ('queued','processing','ready','failed'))
);
--> statement-breakpoint
DROP INDEX "posts_latest";--> statement-breakpoint
DROP INDEX "posts_community_latest";--> statement-breakpoint
DROP INDEX "posts_top";--> statement-breakpoint
DROP INDEX "posts_video_latest";--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "published" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_post_posts_id_fk" FOREIGN KEY ("post") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_owner_accounts_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_jobs_available" ON "media_jobs" USING btree ("available_at") WHERE "media_jobs"."status" in ('queued','processing');--> statement-breakpoint
CREATE INDEX "posts_media" ON "posts" USING btree ("media") WHERE "posts"."hidden_at" is null and "posts"."published";--> statement-breakpoint
CREATE INDEX "posts_poster" ON "posts" USING btree ("poster") WHERE "posts"."hidden_at" is null and "posts"."published" and "posts"."poster" is not null;--> statement-breakpoint
CREATE INDEX "posts_latest" ON "posts" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null and "posts"."published";--> statement-breakpoint
CREATE INDEX "posts_community_latest" ON "posts" USING btree ("community","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null and "posts"."published";--> statement-breakpoint
CREATE INDEX "posts_top" ON "posts" USING btree ("score" DESC NULLS LAST,"created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null and "posts"."published";--> statement-breakpoint
CREATE INDEX "posts_video_latest" ON "posts" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null and "posts"."published" and "posts"."kind" = 'video';