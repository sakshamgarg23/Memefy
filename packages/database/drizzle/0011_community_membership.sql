ALTER TABLE categories ADD COLUMN rules text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE posts ADD COLUMN community_removal_reason text;
--> statement-breakpoint
ALTER TABLE reports ADD COLUMN resolved_at bigint;
--> statement-breakpoint
ALTER TABLE comments ADD COLUMN removed_scope text CHECK (removed_scope IN ('community', 'site'));
--> statement-breakpoint
CREATE TABLE community_comment_reports (
  comment uuid NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reason text NOT NULL,
  created_at bigint NOT NULL,
  resolved_at bigint,
  PRIMARY KEY (comment, account)
);
--> statement-breakpoint
CREATE TABLE community_members (
  community varchar(48) NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (community, account)
);
--> statement-breakpoint
CREATE INDEX community_members_account ON community_members(account, community);
--> statement-breakpoint
CREATE TABLE community_moderators (
  community varchar(48) NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (community, account)
);
--> statement-breakpoint
CREATE TABLE community_restrictions (
  community varchar(48) NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reason text NOT NULL,
  PRIMARY KEY (community, account)
);
--> statement-breakpoint
CREATE TABLE community_pins (
  community varchar(48) PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
  post varchar(96) NOT NULL REFERENCES posts(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE community_appeals (
  post varchar(96) NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  removed_at bigint NOT NULL,
  body text NOT NULL,
  created_at bigint NOT NULL,
  decision text CHECK (decision IN ('uphold', 'restore', 'closed')),
  PRIMARY KEY (post, removed_at)
);
--> statement-breakpoint
CREATE TABLE community_visits (
  community varchar(48) NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  visitor uuid NOT NULL,
  day date NOT NULL,
  shared boolean NOT NULL,
  PRIMARY KEY (community, visitor, day)
);
--> statement-breakpoint
CREATE INDEX community_visits_day ON community_visits(day);
--> statement-breakpoint
DO $$
DECLARE
  runtime_role name;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT SELECT (rules), INSERT (id,name,description,rules), UPDATE (rules) ON public.categories TO %I', runtime_role);
    EXECUTE format('GRANT SELECT (community_removal_reason), UPDATE (community_removal_reason) ON public.posts TO %I', runtime_role);
    EXECUTE format('GRANT SELECT (resolved_at), UPDATE (resolved_at) ON public.reports TO %I', runtime_role);
    EXECUTE format('GRANT SELECT (removed_scope), UPDATE (removed_scope) ON public.comments TO %I', runtime_role);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.community_members, public.community_moderators, public.community_restrictions, public.community_pins, public.community_appeals, public.community_visits, public.community_comment_reports TO %I', runtime_role);
  END LOOP;
END $$;
