CREATE TABLE "board_actions" (
	"post" varchar(96) NOT NULL,
	"actor" uuid NOT NULL,
	"kind" text NOT NULL,
	"earned_at" timestamp with time zone,
	"active" boolean NOT NULL,
	CONSTRAINT "board_actions_post_actor_kind_pk" PRIMARY KEY("post","actor","kind"),
	CONSTRAINT "board_actions_kind_check" CHECK ("board_actions"."kind" in ('moxie','save'))
);
--> statement-breakpoint
CREATE TABLE "board_periods" (
	"kind" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"winners" jsonb,
	CONSTRAINT "board_periods_kind_starts_at_pk" PRIMARY KEY("kind","starts_at"),
	CONSTRAINT "board_periods_kind_check" CHECK ("board_periods"."kind" in ('week','month')),
	CONSTRAINT "board_periods_check" CHECK ("board_periods"."ends_at" > "board_periods"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "mailbox_challenges" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"mailbox_key" text NOT NULL,
	"owner_id" uuid,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "mailbox_key" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "board_unlocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "board_actions" ADD CONSTRAINT "board_actions_post_posts_id_fk" FOREIGN KEY ("post") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_actions" ADD CONSTRAINT "board_actions_actor_accounts_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_challenges" ADD CONSTRAINT "mailbox_challenges_owner_id_accounts_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_earned" ON "board_actions" USING btree ("earned_at","post") WHERE "board_actions"."active" and "board_actions"."earned_at" is not null;--> statement-breakpoint
CREATE INDEX "board_open_periods" ON "board_periods" USING btree ("ends_at") WHERE "board_periods"."winners" is null;--> statement-breakpoint
CREATE INDEX "mailbox_challenges_expiry" ON "mailbox_challenges" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_mailbox_key_unique" UNIQUE("mailbox_key");
--> statement-breakpoint
INSERT INTO board_actions(post,actor,kind,active)
SELECT v.post,v.visitor,'moxie',true FROM votes v JOIN accounts a ON a.id=v.visitor
JOIN posts p ON p.id=v.post WHERE v.value=1 AND a.id<>p.author_account
UNION ALL SELECT b.post,b.account,'save',true FROM bookmarks b
JOIN posts p ON p.id=b.post WHERE b.account<>p.author_account;

UPDATE accounts SET board_unlocked=true WHERE id IN (
  SELECT p.author_account FROM posts p JOIN board_actions e ON e.post=p.id
  WHERE p.published AND p.hidden_at IS NULL AND e.kind='moxie'
  GROUP BY p.id HAVING count(*)>=10
);

CREATE FUNCTION board_ranks(lo timestamptz, hi timestamptz)
RETURNS TABLE(id uuid, handle varchar, moxies int, saves int, points int, rank int)
LANGUAGE sql STABLE AS $$
  WITH grouped AS (
    SELECT p.author_account, count(*) FILTER (WHERE e.kind='moxie')::int AS m,
      count(*) FILTER (WHERE e.kind='save')::int AS s
    FROM board_actions e JOIN posts p ON p.id=e.post
    WHERE e.active AND e.earned_at>=lo AND e.earned_at<hi AND p.published AND p.hidden_at IS NULL
    GROUP BY p.author_account
  )
  SELECT a.id,a.handle,g.m,g.s,g.m+2*g.s,(rank() OVER (ORDER BY g.m+2*g.s DESC))::int
  FROM grouped g JOIN accounts a ON a.id=g.author_account
$$;

-- Serialize scoring with period closure across API replicas. Close a period before
-- changing any input to its result, even when the first visitor arrives days later.
CREATE FUNCTION board_prepare() RETURNS timestamptz LANGUAGE plpgsql AS $$
DECLARE
  moment timestamptz;
  local_time timestamp;
BEGIN
  PERFORM pg_advisory_xact_lock(61740522);
  moment := clock_timestamp();
  local_time := moment AT TIME ZONE 'Asia/Kolkata';
  -- Fill idle calendar windows too. The board had no mutations during the gap.
  INSERT INTO board_periods(kind,starts_at,ends_at)
    SELECT k, tick AT TIME ZONE 'Asia/Kolkata', (tick+step) AT TIME ZONE 'Asia/Kolkata'
    FROM (VALUES ('week',interval '1 week'),('month',interval '1 month')) p(k,step)
    CROSS JOIN LATERAL generate_series(
      coalesce((select max(ends_at) from board_periods where kind=k) AT TIME ZONE 'Asia/Kolkata',date_trunc(k,local_time)),
      date_trunc(k,local_time),step) tick
    ON CONFLICT DO NOTHING;
  UPDATE board_periods b SET winners=(
    SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
    FROM board_ranks(b.starts_at,b.ends_at) r WHERE r.rank=1
  ) WHERE b.winners IS NULL AND b.ends_at<=moment;

  RETURN moment;
END $$;

-- Prevent moderation or deletion immediately after midnight from rewriting yesterday's winner.
CREATE FUNCTION board_before_visibility() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.author_account IS NOT NULL THEN PERFORM board_prepare(); END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER board_post_removed BEFORE DELETE ON posts FOR EACH ROW EXECUTE FUNCTION board_before_visibility();
CREATE TRIGGER board_post_changed BEFORE UPDATE OF hidden_at,published,author_account ON posts
  FOR EACH ROW WHEN (OLD.hidden_at IS DISTINCT FROM NEW.hidden_at OR OLD.published<>NEW.published
    OR OLD.author_account IS DISTINCT FROM NEW.author_account) EXECUTE FUNCTION board_before_visibility();

CREATE FUNCTION board_before_account_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM board_prepare();
  RETURN OLD;
END $$;
CREATE TRIGGER board_account_removed BEFORE DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION board_before_account_delete();

SELECT board_prepare();
