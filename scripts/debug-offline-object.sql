-- =============================================================================
-- TrackSMS offline diagnosis — run on GPS DB (gs @ 192.168.0.120)
-- Replace IMEIs / phone if needed.
-- =============================================================================

SET @imei1 := '352093085934940';   -- AYD-644 Location (shown Offline since Nov 5)
SET @imei2 := '357073298090347';   -- Office (Owais AYD-644) (shown Active today)
SET @hours := 48;

-- 1) Raw rows for both IMEIs
SELECT
  imei,
  name,
  active,
  model AS transport_model,
  vin,
  sim_number,
  plate_number,
  dt_server,
  TIMESTAMPDIFF(HOUR, dt_server, UTC_TIMESTAMP()) AS offline_hours_utc,
  UTC_TIMESTAMP() AS db_utc_now,
  DATE_SUB(UTC_TIMESTAMP(), INTERVAL @hours HOUR) AS offline_cutoff
FROM gs_objects
WHERE imei IN (@imei1, @imei2);

-- 2) Does our TrackSMS offline filter include them?
SELECT
  imei,
  name,
  active,
  model,
  dt_server,
  CASE
    WHEN LOWER(active) <> 'true' THEN 'EXCLUDED: active is not ''true'''
    WHEN dt_server IS NOT NULL
         AND CAST(dt_server AS CHAR) <> '0000-00-00 00:00:00'
         AND dt_server >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL @hours HOUR)
      THEN CONCAT('EXCLUDED: still online/recent (age_h=',
                  ROUND(TIMESTAMPDIFF(SECOND, dt_server, UTC_TIMESTAMP())/3600, 1), ')')
    WHEN model IS NULL OR TRIM(model) = '' THEN 'IN offline list as no_phone (empty Transport model)'
    ELSE 'SHOULD appear in offline list (SMS-ready if model is valid PK mobile)'
  END AS tracksms_verdict
FROM gs_objects
WHERE imei IN (@imei1, @imei2);

-- 3) Phone normalize check (what TrackSMS expects)
SELECT
  imei,
  model AS transport_model,
  TRIM(model) AS model_trimmed,
  CHAR_LENGTH(TRIM(model)) AS model_len,
  model REGEXP '^[0-9+[:space:]()-]+$' AS looks_numeric,
  CASE
    WHEN model IS NULL OR TRIM(model) = '' THEN 'empty'
    WHEN TRIM(model) REGEXP '^03[0-9]{9}$' THEN 'ok_local_03XXXXXXXXX'
    WHEN TRIM(model) REGEXP '^3[0-9]{9}$' THEN 'ok_local_3XXXXXXXXX'
    WHEN TRIM(model) REGEXP '^923[0-9]{9}$' THEN 'ok_923XXXXXXXXX'
    ELSE 'may_fail_normalize — check digits/spaces/extra text'
  END AS phone_shape
FROM gs_objects
WHERE imei IN (@imei1, @imei2);

-- 4) Search by plate / phone fragment
SELECT imei, name, active, model, sim_number, plate_number, dt_server
FROM gs_objects
WHERE plate_number LIKE '%AYD-644%'
   OR name LIKE '%AYD-644%'
   OR name LIKE '%Owais%'
   OR model LIKE '%03452656642%'
   OR model LIKE '%3452656642%'
   OR sim_number LIKE '%3055267507%';

-- =============================================================================
-- Run on TrackSMS app DB (tracksms @ 127.0.0.1) AFTER/AFTER Sync
-- =============================================================================
-- USE tracksms;

-- SELECT week_key, imei, name, phone_raw, phone, phone_status, dt_server, skip_reason, synced_at
-- FROM offline_sync_objects
-- WHERE imei IN ('352093085934940','357073298090347')
--    OR phone_raw LIKE '%03452656642%'
--    OR name LIKE '%AYD-644%';

-- SELECT week_key, phone, phone_raw, object_count, object_imeis, object_names, status, skip_reason
-- FROM offline_sheet
-- WHERE object_imeis LIKE '%352093085934940%'
--    OR object_imeis LIKE '%357073298090347%'
--    OR phone_raw LIKE '%03452656642%'
--    OR phone = '923452656642';
