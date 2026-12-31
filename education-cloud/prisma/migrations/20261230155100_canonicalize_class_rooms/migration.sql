-- 舊房名轉 Room 1/2/3。對唔上嘅舊名（實驗室、5 號課室）入 Room 1。
UPDATE "course_classes"
SET "room" = CASE
  WHEN "room" IN ('Room 1', 'Room 2', 'Room 3') THEN "room"
  WHEN "room" ~ '[1]' AND "room" !~ '[23]' THEN 'Room 1'
  WHEN "room" ~ '[2]' AND "room" !~ '[13]' THEN 'Room 2'
  WHEN "room" ~ '[3]' AND "room" !~ '[12]' THEN 'Room 3'
  WHEN "room" LIKE '%1%' AND "room" NOT LIKE '%2%' AND "room" NOT LIKE '%3%' THEN 'Room 1'
  WHEN "room" LIKE '%2%' AND "room" NOT LIKE '%1%' AND "room" NOT LIKE '%3%' THEN 'Room 2'
  WHEN "room" LIKE '%3%' AND "room" NOT LIKE '%1%' AND "room" NOT LIKE '%2%' THEN 'Room 3'
  ELSE 'Room 1'
END
WHERE "room" IS NULL OR "room" NOT IN ('Room 1', 'Room 2', 'Room 3');

UPDATE "class_schedules" AS s
SET "room" = CASE
  WHEN s."room" IN ('Room 1', 'Room 2', 'Room 3') THEN s."room"
  WHEN s."room" LIKE '%1%' AND s."room" NOT LIKE '%2%' AND s."room" NOT LIKE '%3%' THEN 'Room 1'
  WHEN s."room" LIKE '%2%' AND s."room" NOT LIKE '%1%' AND s."room" NOT LIKE '%3%' THEN 'Room 2'
  WHEN s."room" LIKE '%3%' AND s."room" NOT LIKE '%1%' AND s."room" NOT LIKE '%2%' THEN 'Room 3'
  ELSE c."room"
END
FROM "course_classes" AS c
WHERE s."classId" = c."id"
  AND (s."room" IS NULL OR s."room" NOT IN ('Room 1', 'Room 2', 'Room 3'));
