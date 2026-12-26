import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runningUpdate } from '@conduit/workspace/contracts/machine-settings';

// The worker outlives the engine. A reserved SQLite lock disappears even on a
// crash, so a saved timestamp alone can never block another installation.
export function holdUpdate(dir: string, version: string, since: number) {
  const db = new DatabaseSync(join(dir, 'update-state.sqlite'));
  try {
    // A settings read may briefly hold a reservation while probing a stale record.
    db.exec('PRAGMA busy_timeout=1000');
    db.exec(
      'CREATE TABLE IF NOT EXISTS active (id INTEGER PRIMARY KEY, version TEXT, since INTEGER)',
    );
    db.prepare('INSERT OR REPLACE INTO active VALUES(1,?,?)').run(version, since);
    db.exec('BEGIN IMMEDIATE');
    return () => db.close();
  } catch (error) {
    db.close();
    throw error;
  }
}

export function currentUpdate(release: string | undefined) {
  if (!release) return;
  const file = join(release, '..', 'update-state.sqlite');
  if (!existsSync(file)) return;
  const db = new DatabaseSync(file);
  try {
    try {
      db.exec('BEGIN IMMEDIATE');
      return;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) throw error;
    }
    return runningUpdate.parse(db.prepare('SELECT version,since FROM active WHERE id=1').get());
  } finally {
    db.close();
  }
}
