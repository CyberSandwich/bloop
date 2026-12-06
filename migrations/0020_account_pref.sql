-- Account preferences (sort, columns, type order, pins) as one validated JSON object per user, and the time a file was
-- last opened (the Last Used column; Last Presented is library_file.last_presented_at). Pins replace Up Next: the
-- backfill turns each user's ticked files into a pins list, in tick order. It only inserts where the user has no row,
-- so a second run changes nothing and selected_at stays for rollback. Expand only (ADR 0012).
CREATE TABLE IF NOT EXISTS account_pref (
  user_id TEXT PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  prefs TEXT NOT NULL, updated_at INTEGER NOT NULL);
ALTER TABLE library_file ADD COLUMN opened_at INTEGER;
INSERT OR IGNORE INTO account_pref (user_id, prefs, updated_at)
SELECT user_id, json_object('pins', json(json_group_array(id))), CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM (SELECT user_id, id FROM library_file
      WHERE selected_at IS NOT NULL AND trashed_at IS NULL AND status != 'purged'
      ORDER BY user_id, selected_at, id)
GROUP BY user_id;
