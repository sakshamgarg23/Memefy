ALTER TABLE posts DROP CONSTRAINT posts_kind;
--> statement-breakpoint
ALTER TABLE posts ADD CONSTRAINT posts_kind CHECK (
  kind IN ('image', 'video') OR (kind = 'text' AND media = '' AND poster IS NULL AND alt = '')
);
