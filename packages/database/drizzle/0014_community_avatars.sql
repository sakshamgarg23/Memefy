ALTER TABLE categories ADD COLUMN avatar text
  CHECK (avatar ~ '^(sticker:[a-z-]{1,32}|photo:[a-f0-9-]{36})$');
--> statement-breakpoint
CREATE UNIQUE INDEX categories_photo_avatar ON categories(avatar) WHERE avatar LIKE 'photo:%';
--> statement-breakpoint
UPDATE categories SET avatar = CASE id
  WHEN 'reactions' THEN 'sticker:side-eye-cat'
  WHEN 'animals' THEN 'sticker:selfie-dog'
  WHEN 'work-school' THEN 'sticker:exam-paper'
  WHEN 'relatable' THEN 'sticker:alarm-clock'
END WHERE id IN ('reactions','animals','work-school','relatable');
--> statement-breakpoint
DO $$
DECLARE runtime_role name;
BEGIN
  FOR runtime_role IN
    SELECT rolname FROM pg_roles WHERE rolname IN ('memeify_preview_runtime', 'memeify_production_runtime')
  LOOP
    EXECUTE format('GRANT SELECT (avatar), INSERT (avatar), UPDATE (avatar) ON public.categories TO %I', runtime_role);
  END LOOP;
END $$;
