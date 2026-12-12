ALTER TABLE public.lobby_settings
  ADD COLUMN IF NOT EXISTS radar_noise_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS radar_noise_strength integer NOT NULL DEFAULT 50;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'lobby_settings_radar_noise_strength_range'
      AND conrelid = 'public.lobby_settings'::pg_catalog.regclass
  ) THEN
    ALTER TABLE public.lobby_settings
      ADD CONSTRAINT lobby_settings_radar_noise_strength_range
      CHECK (radar_noise_strength BETWEEN 0 AND 100) NOT VALID;
  END IF;
END
$migration$;

ALTER TABLE public.lobby_settings
  VALIDATE CONSTRAINT lobby_settings_radar_noise_strength_range;
