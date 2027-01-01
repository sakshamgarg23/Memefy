DO $$
DECLARE runtime_role text;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (viewed_at) ON public.post_impressions TO %I', runtime_role);
  END LOOP;
END $$;
