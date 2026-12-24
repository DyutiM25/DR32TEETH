-- One active booking per doctor, date and time.
--
-- Prisma sends this file to Postgres as one transaction. If any step fails,
-- every change below is undone. After fixing the data, run:
--   npx prisma migrate resolve --rolled-back 20261223120000_one_active_booking_per_slot
--   npx prisma migrate deploy

-- Nobody can book while this runs.
LOCK TABLE "appointment" IN SHARE ROW EXCLUSIVE MODE;

-- 1. Stop if a time can't be read as a 24-hour time, such as "25:00" or "9:00 PM".
DO $$
DECLARE
  bad TEXT;
BEGIN
  SELECT string_agg(format('%s (appointment %s)', quote_literal("startTime"), "id"), ', ')
    INTO bad
    FROM "appointment"
   WHERE "startTime" !~ '^\s*([01]?[0-9]|2[0-3]):[0-5][0-9]\s*$';

  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Migration stopped, nothing was changed. These times can''t be converted to HH:MM: %', bad;
  END IF;
END $$;

-- 2. Write every time the same way: "9:00" becomes "09:00".
UPDATE "appointment"
   SET "startTime" = lpad(regexp_replace("startTime", '\s', '', 'g'), 5, '0'),
       "updatedAt" = now() AT TIME ZONE 'UTC'
 WHERE "startTime" !~ '^[0-9]{2}:[0-9]{2}$';

-- 3. Stop if two visits in one slot were both started or completed. Those are
--    real medical visits, so a person has to decide. A visit with consultation
--    notes counts as started, whatever its status says.
DO $$
DECLARE
  bad TEXT;
BEGIN
  SELECT string_agg(slot, '; ')
    INTO bad
    FROM (
      SELECT format('%s %s, doctor %s (appointments %s)',
                    a."appointmentDate", a."startTime", a."doctorId", string_agg(a."id", ', ')) AS slot
        FROM "appointment" a
        LEFT JOIN "consultation" c ON c."appointmentId" = a."id"
       WHERE a."status" <> 'cancelled'
         AND (a."status" IN ('in_progress', 'completed') OR c."id" IS NOT NULL)
       GROUP BY a."doctorId", a."appointmentDate", a."startTime"
      HAVING count(*) > 1
    ) slots;

  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Migration stopped, nothing was changed. These slots have more than one started or completed visit: %', bad;
  END IF;
END $$;

-- 4. Keep one booking per slot: the visit that started, otherwise the one
--    booked first. Cancel the rest. Nothing is deleted.
WITH ranked AS (
  SELECT a."id",
         row_number() OVER (
           PARTITION BY a."doctorId", a."appointmentDate", a."startTime"
           ORDER BY (a."status" IN ('in_progress', 'completed') OR c."id" IS NOT NULL) DESC,
                    a."createdAt", a."id"
         ) AS place
    FROM "appointment" a
    LEFT JOIN "consultation" c ON c."appointmentId" = a."id"
   WHERE a."status" <> 'cancelled'
)
UPDATE "appointment" a
   SET "status" = 'cancelled',
       "updatedAt" = now() AT TIME ZONE 'UTC'
  FROM ranked
 WHERE ranked."id" = a."id" AND ranked.place > 1;

-- 5. From here on, Postgres refuses a second active booking for a slot.
CREATE UNIQUE INDEX "appointment_active_slot_key"
    ON "appointment" ("doctorId", "appointmentDate", "startTime")
 WHERE "status" <> 'cancelled';
