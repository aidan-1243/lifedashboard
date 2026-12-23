-- 2026-11-30: Home "Who" is now a choice: a user id, 'either' or 'pro' (was free text: DIY / Pro / DIY / Pro).
UPDATE tasks SET details = json_set(details, '$.who', CASE WHEN json_extract(details, '$.who') = 'Pro' THEN 'pro' ELSE 'either' END)
  WHERE kind = 'home' AND (json_extract(details, '$.who') IS NULL OR json_extract(details, '$.who') NOT GLOB '[0-9]*' AND json_extract(details, '$.who') NOT IN ('either', 'pro'));
