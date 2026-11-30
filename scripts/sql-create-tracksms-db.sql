-- Run on backend 192.168.0.120 as MariaDB root:
--   mysql -u root -p < scripts/sql-create-tracksms-db.sql
-- Then set matching passwords in /opt/tracksmsapi/.env

CREATE DATABASE IF NOT EXISTS tracksms
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- App read/write user (localhost only)
CREATE USER IF NOT EXISTS 'tracksms_app'@'127.0.0.1' IDENTIFIED BY 'CHANGE_ME_APP_DB_PASSWORD';
CREATE USER IF NOT EXISTS 'tracksms_app'@'localhost' IDENTIFIED BY 'CHANGE_ME_APP_DB_PASSWORD';
GRANT ALL PRIVILEGES ON tracksms.* TO 'tracksms_app'@'127.0.0.1';
GRANT ALL PRIVILEGES ON tracksms.* TO 'tracksms_app'@'localhost';

-- GPS read-only user (localhost only) — SELECT on gs only
CREATE USER IF NOT EXISTS 'tracksms_gps'@'127.0.0.1' IDENTIFIED BY 'CHANGE_ME_GPS_READONLY_PASSWORD';
CREATE USER IF NOT EXISTS 'tracksms_gps'@'localhost' IDENTIFIED BY 'CHANGE_ME_GPS_READONLY_PASSWORD';
GRANT SELECT ON gs.* TO 'tracksms_gps'@'127.0.0.1';
GRANT SELECT ON gs.* TO 'tracksms_gps'@'localhost';

FLUSH PRIVILEGES;
