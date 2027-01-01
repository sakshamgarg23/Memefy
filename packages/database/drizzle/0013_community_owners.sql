ALTER TABLE categories ADD COLUMN owner_account uuid REFERENCES accounts(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX categories_owner_account ON categories(owner_account) WHERE owner_account IS NOT NULL;
--> statement-breakpoint
DO $$
DECLARE runtime_role name;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT SELECT (owner_account), INSERT (owner_account), UPDATE (name, description) ON public.categories TO %I', runtime_role);
  END LOOP;
END $$;
