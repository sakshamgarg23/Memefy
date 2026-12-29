CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"handle" varchar(28) NOT NULL,
	"password" text NOT NULL,
	CONSTRAINT "accounts_handle_unique" UNIQUE("handle")
);
--> statement-breakpoint
CREATE TABLE "bookmarks" (
	"account" uuid NOT NULL,
	"post" varchar(96) NOT NULL,
	CONSTRAINT "bookmarks_account_post_pk" PRIMARY KEY("account","post")
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"post" varchar(96) NOT NULL,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "request_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"expires_at" bigint NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" varchar(96) PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"community" varchar(48) NOT NULL,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"kind" text NOT NULL,
	"media" text NOT NULL,
	"poster" text,
	"alt" text NOT NULL,
	"tags" text NOT NULL,
	"created_at" bigint NOT NULL,
	"hidden_at" bigint,
	"score" integer DEFAULT 0 NOT NULL,
	"comment_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "posts_kind" CHECK ("posts"."kind" in ('image', 'video'))
);
--> statement-breakpoint
CREATE TABLE "presence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"seen_at" bigint NOT NULL,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"post" varchar(96) NOT NULL,
	"account" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "reports_post_account_pk" PRIMARY KEY("post","account")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"digest" text PRIMARY KEY NOT NULL,
	"account" uuid,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "votes" (
	"post" varchar(96) NOT NULL,
	"visitor" uuid NOT NULL,
	"value" smallint NOT NULL,
	CONSTRAINT "votes_post_visitor_pk" PRIMARY KEY("post","visitor"),
	CONSTRAINT "votes_value" CHECK ("votes"."value" in (-1, 1))
);
--> statement-breakpoint
ALTER TABLE "bookmarks" ADD CONSTRAINT "bookmarks_account_accounts_id_fk" FOREIGN KEY ("account") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookmarks" ADD CONSTRAINT "bookmarks_post_posts_id_fk" FOREIGN KEY ("post") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_post_posts_id_fk" FOREIGN KEY ("post") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_community_categories_id_fk" FOREIGN KEY ("community") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_post_posts_id_fk" FOREIGN KEY ("post") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_account_accounts_id_fk" FOREIGN KEY ("account") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_account_accounts_id_fk" FOREIGN KEY ("account") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "votes" ADD CONSTRAINT "votes_post_posts_id_fk" FOREIGN KEY ("post") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_post_date" ON "comments" USING btree ("post","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "posts_latest" ON "posts" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null;--> statement-breakpoint
CREATE INDEX "posts_community_latest" ON "posts" USING btree ("community","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null;--> statement-breakpoint
CREATE INDEX "posts_top" ON "posts" USING btree ("score" DESC NULLS LAST,"created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null;--> statement-breakpoint
CREATE INDEX "posts_video_latest" ON "posts" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "posts"."hidden_at" is null and "posts"."kind" = 'video';--> statement-breakpoint
CREATE INDEX "posts_search" ON "posts" USING gin (to_tsvector('simple', "title" || ' ' || "body" || ' ' || "alt" || ' ' || "tags" || ' ' || "author"));--> statement-breakpoint
CREATE INDEX "presence_seen" ON "presence" USING btree ("seen_at");--> statement-breakpoint
CREATE INDEX "sessions_expiry" ON "sessions" USING btree ("expires_at");
--> statement-breakpoint
INSERT INTO "posts" (id,title,community,author,body,kind,media,poster,alt,tags,created_at) VALUES
  ('group-chat-loop', 'The group chat after I say “quick question”', 'relatable', 'Memeify', '', 'video', '/memes/group-chat-loop.webm', '/memes/group-chat.jpg', 'A grumpy cat waits at a computer while messages go unanswered.', 'cat messages no reply texting', (extract(epoch from statement_timestamp()) * 1000)::bigint - 0),
  ('panic-mode', 'Pick a partner', 'reactions', 'Memeify', '', 'image', '/memes/panic-mode.jpg', NULL, 'A startled chihuahua on a sofa. When the teacher says pick a partner.', 'dog nervous panic awkward classroom', (extract(epoch from statement_timestamp()) * 1000)::bigint - 60000),
  ('one-more-tab', 'One more tab', 'work-school', 'Memeify', '', 'image', '/memes/one-more-tab.jpg', NULL, 'A tired student stares past his laptop. Me opening another tab to solve the first tab.', 'study laptop computer tabs tired procrastination', (extract(epoch from statement_timestamp()) * 1000)::bigint - 120000),
  ('the-box-is-fine', 'The box is fine', 'animals', 'Memeify', '', 'image', '/memes/the-box-is-fine.jpg', NULL, 'An orange cat overflows a cardboard box. The box is fine. Thanks for asking.', 'cat orange cardboard stubborn unimpressed', (extract(epoch from statement_timestamp()) * 1000)::bigint - 180000),
  ('midnight-loop', 'Checking the fridge again like anything changed', 'relatable', 'Memeify', '', 'video', '/memes/midnight-loop.webm', '/memes/fridge-again.jpg', 'A person checks the fridge again and again as the clock gets later.', 'snack hungry food late night kitchen', (extract(epoch from statement_timestamp()) * 1000)::bigint - 240000),
  ('dont-laugh', 'Trying not to laugh', 'reactions', 'Memeify', '', 'image', '/memes/dont-laugh.jpg', NULL, 'A woman in an office covers her smile. When the joke is funnier because you can’t laugh.', 'funny laughter office meeting giggle smile', (extract(epoch from statement_timestamp()) * 1000)::bigint - 300000),
  ('quick-call', 'Quick call?', 'work-school', 'Memeify', '', 'image', '/memes/quick-call.jpg', NULL, 'A man in a tie looks skeptically at a webcam. Quick call? It was not quick.', 'office teams zoom meeting coworker', (extract(epoch from statement_timestamp()) * 1000)::bigint - 360000),
  ('budget-plans', 'Making budget plans', 'animals', 'Memeify', '', 'image', '/memes/budget-plans.jpg', NULL, 'A raccoon clasps its hands in the dark. Me making plans with money I don’t have.', 'raccoon broke money scheming suspicious', (extract(epoch from statement_timestamp()) * 1000)::bigint - 420000),
  ('tomorrow-problem', 'Tomorrow’s problem', 'relatable', 'Memeify', '', 'image', '/memes/tomorrow-problem.jpg', NULL, 'Someone hides under a pink blanket with popcorn. I have so much to do. Good night.', 'sleep couch blanket lazy procrastination', (extract(epoch from statement_timestamp()) * 1000)::bigint - 480000),
  ('suspicious-sip', 'Suspicious sip', 'reactions', 'Memeify', '', 'image', '/memes/suspicious-sip.jpg', NULL, 'A woman raises an eyebrow while sipping coffee. Me when the story changes midway.', 'side eye skeptical gossip coffee tea', (extract(epoch from statement_timestamp()) * 1000)::bigint - 540000),
  ('pop-quiz', 'The pop quiz', 'work-school', 'Memeify', '', 'image', '/memes/pop-quiz.jpg', NULL, 'A student in glasses looks baffled by a piece of paper. I studied everything except this.', 'exam test college university homework class', (extract(epoch from statement_timestamp()) * 1000)::bigint - 600000),
  ('in-five', 'Leaving in five', 'animals', 'Memeify', '', 'image', '/memes/in-five.jpg', NULL, 'A shiba inu gives a look from a car seat. When they say we’re leaving in five.', 'dog waiting on my way side eye car late', (extract(epoch from statement_timestamp()) * 1000)::bigint - 660000),
  ('fridge-again', 'The midnight fridge', 'relatable', 'Memeify', '', 'image', '/memes/fridge-again.jpg', NULL, 'A person in pajamas stares into the fridge. Checking the fridge for a plot twist.', 'snack hungry food late night kitchen', (extract(epoch from statement_timestamp()) * 1000)::bigint - 720000),
  ('instructions-unclear', 'Instructions unclear', 'reactions', 'Memeify', '', 'image', '/memes/instructions-unclear.jpg', NULL, 'A man lifts his hands in confusion. When the instructions are it’s obvious.', 'confused what unclear baffled question', (extract(epoch from statement_timestamp()) * 1000)::bigint - 780000),
  ('group-chat', 'Waiting on the group chat', 'relatable', 'Memeify', '', 'image', '/memes/group-chat.jpg', NULL, 'A grumpy orange cat at an old computer. Me waiting for the group chat to reply.', 'cat no reply patient messages left on read', (extract(epoch from statement_timestamp()) * 1000)::bigint - 840000);
