ALTER TABLE posts ADD COLUMN media_width integer, ADD COLUMN media_height integer,
  ADD COLUMN media_variants jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
CREATE INDEX posts_media_variants ON posts USING gin(media_variants) WHERE published AND hidden_at IS NULL;
--> statement-breakpoint
DO $$
DECLARE runtime_role name;
BEGIN
  FOR runtime_role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('memeify_production_runtime','memeify_preview_runtime')
  LOOP
    EXECUTE format('GRANT SELECT (media_width,media_height,media_variants), UPDATE (media_width,media_height,media_variants,kind) ON public.posts TO %I',runtime_role);
  END LOOP;
END $$;
