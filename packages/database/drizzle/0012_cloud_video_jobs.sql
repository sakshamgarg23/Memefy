ALTER TABLE media_jobs ADD COLUMN storage text NOT NULL DEFAULT 'local'
  CONSTRAINT media_jobs_storage CHECK (storage IN ('local', 'r2'));
--> statement-breakpoint
DO $$
DECLARE runtime_role name;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT SELECT (post, owner, source, status, attempts, available_at, claim, storage), INSERT (post, owner, source, available_at, storage), UPDATE (status, attempts, available_at, claim) ON public.media_jobs TO %I', runtime_role);
    EXECUTE format('GRANT UPDATE (media, poster, published) ON public.posts TO %I', runtime_role);
  END LOOP;
END $$;
