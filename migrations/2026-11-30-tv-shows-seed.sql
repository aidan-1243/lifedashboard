-- 2026-11-30: your current TV shows (run after the TV Shows code is live). The 15-minute cron fills in
-- service, status and episodes from TVmaze. Shared, reminders for both of you, every episode.
INSERT INTO tasks (user_id, shared, kind, title, details, repeat, remind_to, created_at)
SELECT 1, 1, 'show', v.title, json_object('tvmaze', v.id, 'remind', 'episode'), 'never', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (SELECT 2900 AS id, 'Below Deck' AS title UNION ALL SELECT 16791, 'Below Deck Mediterranean' UNION ALL SELECT 57042, 'Below Deck Down Under'
  UNION ALL SELECT 45485, 'Below Deck Sailing Yacht' UNION ALL SELECT 114, 'Survivor' UNION ALL SELECT 18, 'The Amazing Race'
  UNION ALL SELECT 58177, 'The Traitors' UNION ALL SELECT 75632, 'The Pitt' UNION ALL SELECT 44933, 'Severance' UNION ALL SELECT 61739, 'Hijack') v
WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.kind = 'show' AND t.archived = 0 AND json_extract(t.details, '$.tvmaze') = v.id);
