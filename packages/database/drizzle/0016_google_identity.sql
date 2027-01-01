ALTER TABLE "accounts" ADD COLUMN "google_auth_id" text;
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_google_auth_id_unique" UNIQUE("google_auth_id");
--> statement-breakpoint
DO $$
DECLARE runtime_role name;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT SELECT (google_auth_id), INSERT (google_auth_id), UPDATE (google_auth_id) ON public.accounts TO %I', runtime_role);
    IF to_regclass('neon_auth."user"') IS NOT NULL THEN
      EXECUTE format('GRANT USAGE ON SCHEMA neon_auth TO %I', runtime_role);
      EXECUTE format('GRANT SELECT (id, banned, "banExpires") ON neon_auth."user" TO %I', runtime_role);
    END IF;
  END LOOP;
END $$;
