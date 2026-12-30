ALTER TABLE "posts" ADD COLUMN "trending_excluded_at" bigint;
--> statement-breakpoint
DO $$
DECLARE
  runtime_role name;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT UPDATE (hidden_at, trending_excluded_at) ON public.posts TO %I', runtime_role);
  END LOOP;
END $$;
