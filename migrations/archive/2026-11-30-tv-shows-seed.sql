-- 2026-11-30: your current TV shows (run after the TV Shows code is live). The 15-minute cron fills in
-- service, status and episodes from TVmaze. Shared, reminders for both of you, every episode.
INSERT INTO tasks (user_id, shared, kind, title, details, repeat, remind_to, created_at)
SELECT 1, 1, 'show', json_extract(v.value, '$[1]'), json_object('tvmaze', json_extract(v.value, '$[0]'), 'remind', 'episode'), 'never', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM json_each('[[2900,"Below Deck"],[16791,"Below Deck Mediterranean"],[57042,"Below Deck Down Under"],[45485,"Below Deck Sailing Yacht"],[114,"Survivor"],[18,"The Amazing Race"],[58177,"The Traitors"],[75632,"The Pitt"],[44933,"Severance"],[61739,"Hijack"]]') v
WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.kind = 'show' AND t.archived = 0 AND json_extract(t.details, '$.tvmaze') = json_extract(v.value, '$[0]'));
