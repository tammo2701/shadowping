-- Optional movement-sensitive accuracy for the player's own radar scan.
-- Existing lobbies remain behaviorally unchanged because the feature defaults off.
ALTER TABLE public.lobby_settings
  ADD COLUMN IF NOT EXISTS radar_movement_signal_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS radar_movement_signal_mode text NOT NULL DEFAULT 'moving_clearer',
  ADD COLUMN IF NOT EXISTS radar_movement_strength integer NOT NULL DEFAULT 50;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'lobby_settings_radar_movement_signal_mode_check'
      AND conrelid = 'public.lobby_settings'::pg_catalog.regclass
  ) THEN
    ALTER TABLE public.lobby_settings
      ADD CONSTRAINT lobby_settings_radar_movement_signal_mode_check
      CHECK (radar_movement_signal_mode IN ('moving_clearer', 'still_clearer')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conname = 'lobby_settings_radar_movement_strength_range'
      AND conrelid = 'public.lobby_settings'::pg_catalog.regclass
  ) THEN
    ALTER TABLE public.lobby_settings
      ADD CONSTRAINT lobby_settings_radar_movement_strength_range
      CHECK (radar_movement_strength BETWEEN 0 AND 100) NOT VALID;
  END IF;
END
$migration$;

ALTER TABLE public.lobby_settings
  VALIDATE CONSTRAINT lobby_settings_radar_movement_signal_mode_check;
ALTER TABLE public.lobby_settings
  VALIDATE CONSTRAINT lobby_settings_radar_movement_strength_range;
