-- 2026-11-30: Home "Takes" is now a fixed list (public/home.js TAKES); tidy the old free-text values.
UPDATE tasks SET details = json_set(details, '$.est', CASE json_extract(details, '$.est')
    WHEN '60 min' THEN '1 hr' WHEN '90 min' THEN '1.5 hrs' WHEN '2 mins' THEN '2 min' WHEN '25 min' THEN '30 min' END)
  WHERE kind = 'home' AND json_extract(details, '$.est') IN ('60 min', '90 min', '2 mins', '25 min');
