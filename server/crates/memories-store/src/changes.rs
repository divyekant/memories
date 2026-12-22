//! `changes.db`: the history of the writes, for the web UI. One row tells what
//! one write did to one memory: the text before, the text after, and the tool
//! that wrote it. The history is not the store: a failed write of a row does
//! not stop the write of the memory, and rows older than `days` go away.
//!
//! A deleted record is in its row as JSON, so that the delete can be undone.

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, Row, ToSql, params, params_from_iter};
use serde_json::{Value, json};

const DAY_MS: i64 = 86_400_000;
/// The least time between two removals of the old rows.
const PURGE_EVERY_MS: i64 = 3_600_000;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    ids TEXT NOT NULL,
    old_ids TEXT NOT NULL,
    source TEXT NOT NULL,
    old_text TEXT,
    new_text TEXT,
    old_value TEXT,
    new_value TEXT,
    record TEXT,
    client TEXT NOT NULL,
    reason TEXT NOT NULL,
    count INTEGER NOT NULL,
    undone INTEGER
);
CREATE INDEX IF NOT EXISTS idx_changes_ts ON changes(ts);
CREATE TABLE IF NOT EXISTS change_memories (
    memory_id INTEGER NOT NULL,
    change_id INTEGER NOT NULL,
    PRIMARY KEY (memory_id, change_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_change_memories_change ON change_memories(change_id);
";

/// The project of a source: the part after the first `/`.
const PROJECT: &str =
    "CASE WHEN instr(source, '/') > 0 THEN substr(source, instr(source, '/') + 1) ELSE source END";

const COLUMNS: &str = "id, strftime('%Y-%m-%dT%H:%M:%fZ', ts / 1000.0, 'unixepoch'), kind, ids, \
     old_ids, source, old_text, new_text, old_value, new_value, record, client, reason, count, \
     strftime('%Y-%m-%dT%H:%M:%fZ', undone / 1000.0, 'unixepoch')";

/// One write to one memory (or one summary of a large write: `count` memories
/// and no IDs).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Change {
    /// `added`, `replaced`, `edited`, `archived`, `restored`, `deleted`,
    /// `moved`, `category`, `pinned`, `unpinned` or `redone`.
    pub kind: &'static str,
    /// The memories after the write.
    pub ids: Vec<i64>,
    /// The memories that the write replaced.
    pub old_ids: Vec<i64>,
    pub source: String,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    /// The source or the category before and after a `moved` or `category` write.
    pub old_value: Option<String>,
    pub new_value: Option<String>,
    /// The deleted record as JSON.
    pub record: Option<String>,
    pub client: String,
    /// The job or the rule that made the write. Empty for a direct write.
    pub reason: String,
    pub count: i64,
    /// Unix time in milliseconds. 0 is now.
    pub ts: i64,
}

/// One stored row.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredChange {
    pub id: i64,
    pub ts: String,
    pub kind: String,
    pub ids: Vec<i64>,
    pub old_ids: Vec<i64>,
    pub source: String,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    pub old_value: Option<String>,
    pub new_value: Option<String>,
    pub record: Option<String>,
    pub client: String,
    pub reason: String,
    pub count: i64,
    pub undone: Option<String>,
}

impl StoredChange {
    /// True if `POST /changes/{id}/undo` can take this write back.
    pub fn can_undo(&self) -> bool {
        self.undone.is_none()
            && match self.kind.as_str() {
                "replaced" => !self.old_ids.is_empty(),
                "edited" => self.old_text.is_some() && !self.ids.is_empty(),
                "moved" => self.old_value.is_some() && !self.ids.is_empty(),
                "archived" => !self.ids.is_empty(),
                "deleted" => self.record.is_some(),
                _ => false,
            }
    }

    /// True if `POST /changes/{id}/redo` can do this write again.
    pub fn can_redo(&self) -> bool {
        self.undone.is_some()
            && matches!(
                self.kind.as_str(),
                "replaced" | "edited" | "moved" | "archived"
            )
    }

    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "ts": self.ts, "kind": self.kind, "memory_ids": self.ids,
            "old_ids": self.old_ids, "source": self.source, "old_text": self.old_text,
            "new_text": self.new_text, "old_value": self.old_value, "new_value": self.new_value,
            "client": self.client, "reason": self.reason, "count": self.count,
            "undone_at": self.undone, "can_undo": self.can_undo(),
        })
    }

    fn read(r: &Row<'_>) -> rusqlite::Result<Self> {
        let ids = |i| -> rusqlite::Result<Vec<i64>> {
            Ok(serde_json::from_str(&r.get::<_, String>(i)?).unwrap_or_default())
        };
        Ok(Self {
            id: r.get(0)?,
            ts: r.get(1)?,
            kind: r.get(2)?,
            ids: ids(3)?,
            old_ids: ids(4)?,
            source: r.get(5)?,
            old_text: r.get(6)?,
            new_text: r.get(7)?,
            old_value: r.get(8)?,
            new_value: r.get(9)?,
            record: r.get(10)?,
            client: r.get(11)?,
            reason: r.get(12)?,
            count: r.get(13)?,
            undone: r.get(14)?,
        })
    }
}

/// Which rows a read returns. An empty list or `None` sets no limit, but
/// `sources: Some([])` matches no row.
#[derive(Clone, Debug, Default)]
pub struct ChangeFilter {
    /// Unix time in milliseconds.
    pub since: i64,
    pub kinds: Vec<String>,
    pub memory_id: Option<i64>,
    pub sources: Option<Vec<String>>,
    pub project: Option<String>,
}

impl ChangeFilter {
    fn sql(&self) -> (String, Vec<Box<dyn ToSql>>) {
        let mut sql = "ts >= ?".to_owned();
        let mut p: Vec<Box<dyn ToSql>> = vec![Box::new(self.since)];
        if !self.kinds.is_empty() {
            sql += " AND kind IN (SELECT value FROM json_each(?))";
            p.push(Box::new(json!(self.kinds).to_string()));
        }
        if let Some(id) = self.memory_id {
            sql += " AND id IN (SELECT change_id FROM change_memories WHERE memory_id = ?)";
            p.push(Box::new(id));
        }
        if let Some(s) = &self.sources {
            sql += " AND source IN (SELECT value FROM json_each(?))";
            p.push(Box::new(json!(s).to_string()));
        }
        if let Some(project) = &self.project {
            sql += &format!(" AND {PROJECT} = ?");
            p.push(Box::new(project.clone()));
        }
        (sql, p)
    }
}

/// The rows of one project, for the list of what the tools learned.
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectChanges {
    pub project: String,
    pub count: i64,
    pub newest: Vec<StoredChange>,
}

pub struct ChangeLog {
    conn: Mutex<Connection>,
    days: i64,
    purged: Mutex<i64>,
}

type Result<T> = rusqlite::Result<T>;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

impl ChangeLog {
    /// Opens or makes the file and removes the rows older than `days`.
    pub fn open(path: &Path, days: u64) -> Result<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(SCHEMA)?;
        let log = Self {
            conn: Mutex::new(conn),
            days: days.clamp(1, 36_500) as i64,
            purged: Mutex::new(0),
        };
        log.purge()?;
        Ok(log)
    }

    pub fn days(&self) -> i64 {
        self.days
    }

    /// True after [`Self::fill`]: the file has the memories that the server
    /// stored before it kept a history.
    pub fn is_filled(&self) -> Result<bool> {
        self.conn()
            .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .map(|v| v > 0)
    }

    /// Writes the rows of the time before the history, one time.
    pub fn fill(&self, changes: &[Change]) -> Result<()> {
        self.record(changes)?;
        self.conn().pragma_update(None, "user_version", 1)
    }

    /// The oldest time that the history keeps, in Unix milliseconds.
    pub fn cutoff(&self) -> i64 {
        now_ms() - self.days * DAY_MS
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn purge(&self) -> Result<()> {
        let now = now_ms();
        let mut last = self.purged.lock().unwrap_or_else(|e| e.into_inner());
        if now - *last < PURGE_EVERY_MS {
            return Ok(());
        }
        let cutoff = now - self.days * DAY_MS;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM change_memories WHERE change_id IN (SELECT id FROM changes WHERE ts < ?)",
            [cutoff],
        )?;
        tx.execute("DELETE FROM changes WHERE ts < ?", [cutoff])?;
        tx.commit()?;
        *last = now;
        Ok(())
    }

    /// Writes the rows in one transaction.
    pub fn record(&self, changes: &[Change]) -> Result<()> {
        if changes.is_empty() {
            return Ok(());
        }
        {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            {
                let mut row = tx.prepare_cached(
                    "INSERT INTO changes (ts, kind, ids, old_ids, source, old_text, new_text, \
                     old_value, new_value, record, client, reason, count) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                )?;
                let mut link = tx.prepare_cached(
                    "INSERT OR IGNORE INTO change_memories (memory_id, change_id) VALUES (?, ?)",
                )?;
                for c in changes {
                    let id = row.insert(params![
                        if c.ts > 0 { c.ts } else { now_ms() },
                        c.kind,
                        json!(c.ids).to_string(),
                        json!(c.old_ids).to_string(),
                        c.source,
                        c.old_text,
                        c.new_text,
                        c.old_value,
                        c.new_value,
                        c.record,
                        c.client,
                        c.reason,
                        c.count.max(1),
                    ])?;
                    for m in c.ids.iter().chain(&c.old_ids) {
                        link.execute([*m, id])?;
                    }
                }
            }
            tx.commit()?;
        }
        self.purge()
    }

    pub fn get(&self, id: i64) -> Result<Option<StoredChange>> {
        self.conn()
            .query_row(
                &format!("SELECT {COLUMNS} FROM changes WHERE id = ?"),
                [id],
                StoredChange::read,
            )
            .optional()
    }

    /// The rows of `filter`, newest first, and their number.
    pub fn list(
        &self,
        filter: &ChangeFilter,
        limit: i64,
        offset: i64,
    ) -> Result<(Vec<StoredChange>, i64)> {
        let (sql, mut p) = filter.sql();
        let c = self.conn();
        let total = c.query_row(
            &format!("SELECT COUNT(*) FROM changes WHERE {sql}"),
            params_from_iter(&p),
            |r| r.get(0),
        )?;
        p.push(Box::new(limit));
        p.push(Box::new(offset));
        let mut st = c.prepare(&format!(
            "SELECT {COLUMNS} FROM changes WHERE {sql} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?"
        ))?;
        let rows = st.query_map(params_from_iter(&p), StoredChange::read)?;
        Ok((rows.collect::<Result<_>>()?, total))
    }

    /// The number of memories of each kind (the sum of `count`).
    pub fn counts(&self, filter: &ChangeFilter) -> Result<Vec<(String, i64)>> {
        let (sql, p) = filter.sql();
        let c = self.conn();
        let mut st = c.prepare(&format!(
            "SELECT kind, SUM(count) FROM changes WHERE {sql} GROUP BY kind ORDER BY kind"
        ))?;
        let rows = st.query_map(params_from_iter(&p), |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect()
    }

    /// The projects of the rows, the largest first, each with its newest `each` rows.
    pub fn by_project(&self, filter: &ChangeFilter, each: i64) -> Result<Vec<ProjectChanges>> {
        let (sql, mut p) = filter.sql();
        p.push(Box::new(each));
        let c = self.conn();
        let mut st = c.prepare(&format!(
            "SELECT {COLUMNS}, project, total FROM (
                 SELECT *, {PROJECT} AS project,
                        SUM(count) OVER (PARTITION BY {PROJECT}) AS total,
                        ROW_NUMBER() OVER (PARTITION BY {PROJECT} ORDER BY ts DESC, id DESC) AS n
                 FROM changes WHERE {sql})
             WHERE n <= ? ORDER BY total DESC, project, n"
        ))?;
        let mut rows = st.query(params_from_iter(&p))?;
        let mut out: Vec<ProjectChanges> = Vec::new();
        while let Some(r) = rows.next()? {
            let project: String = r.get(15)?;
            if out.last().is_none_or(|g| g.project != project) {
                out.push(ProjectChanges {
                    project,
                    count: r.get(16)?,
                    newest: Vec::new(),
                });
            }
            let row = StoredChange::read(r)?;
            out.last_mut().expect("just pushed").newest.push(row);
        }
        Ok(out)
    }

    /// The sources of the rows since `since` (a scoped key sees some of them).
    pub fn sources(&self, since: i64) -> Result<Vec<String>> {
        let c = self.conn();
        let mut st = c.prepare("SELECT DISTINCT source FROM changes WHERE ts >= ?")?;
        let rows = st.query_map([since], |r| r.get(0))?;
        rows.collect()
    }

    /// `undone: false` after a redo.
    pub fn mark_undone(&self, id: i64, undone: bool) -> Result<()> {
        self.conn().execute(
            "UPDATE changes SET undone = ? WHERE id = ?",
            params![undone.then(now_ms), id],
        )?;
        Ok(())
    }

    /// Removes each row that has a text of these memories: a person deleted
    /// them for good.
    pub fn forget(&self, ids: &[i64]) -> Result<()> {
        let list = json!(ids).to_string();
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM changes WHERE id IN (SELECT change_id FROM change_memories \
             WHERE memory_id IN (SELECT value FROM json_each(?)))",
            [&list],
        )?;
        tx.execute(
            "DELETE FROM change_memories WHERE change_id NOT IN (SELECT id FROM changes)",
            [],
        )?;
        tx.commit()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("memories-changes-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn open(&self, days: u64) -> ChangeLog {
            ChangeLog::open(&self.0.join("changes.db"), days).unwrap()
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn added(id: i64, source: &str) -> Change {
        Change {
            kind: "added",
            ids: vec![id],
            source: source.into(),
            new_text: Some(format!("text {id}")),
            count: 1,
            ..Change::default()
        }
    }

    fn ids(rows: &[StoredChange]) -> Vec<i64> {
        rows.iter().map(|r| r.ids[0]).collect()
    }

    #[test]
    fn rows_are_newest_first_with_filters_and_counts() {
        let dir = TempDir::new("list");
        let log = dir.open(30);
        assert!(!log.is_filled().unwrap());
        let replaced = Change {
            kind: "replaced",
            ids: vec![9],
            old_ids: vec![2, 3],
            source: "codex/api".into(),
            old_text: Some("old".into()),
            new_text: Some("new".into()),
            client: "codex".into(),
            reason: "extraction".into(),
            count: 1,
            ..Change::default()
        };
        log.record(&[
            added(1, "claude-code/shop"),
            added(2, "codex/api"),
            replaced,
        ])
        .unwrap();
        let all = ChangeFilter::default();
        let (rows, total) = log.list(&all, 10, 0).unwrap();
        assert_eq!((ids(&rows), total), (vec![9, 2, 1], 3));
        assert!(
            rows[0].ts.ends_with('Z') && rows[0].ts.len() == 24,
            "{}",
            rows[0].ts
        );
        assert_eq!(ids(&log.list(&all, 1, 1).unwrap().0), vec![2]);
        // A memory finds the writes that made it and the write that replaced it.
        let of = ChangeFilter {
            memory_id: Some(2),
            ..all.clone()
        };
        assert_eq!(ids(&log.list(&of, 10, 0).unwrap().0), vec![9, 2]);
        let kinds = ChangeFilter {
            kinds: vec!["added".into()],
            ..all.clone()
        };
        assert_eq!(log.list(&kinds, 10, 0).unwrap().1, 2);
        let scoped = |s: &[&str]| ChangeFilter {
            sources: Some(s.iter().map(|x| x.to_string()).collect()),
            ..ChangeFilter::default()
        };
        assert_eq!(
            log.list(&scoped(&["claude-code/shop"]), 10, 0).unwrap().1,
            1
        );
        assert_eq!(log.list(&scoped(&[]), 10, 0).unwrap().1, 0);
        assert_eq!(
            log.counts(&all).unwrap(),
            vec![("added".to_owned(), 2), ("replaced".to_owned(), 1)]
        );
        log.fill(&[Change {
            ts: now_ms() - DAY_MS,
            ..added(7, "a/b")
        }])
        .unwrap();
        assert_eq!(ids(&log.list(&all, 10, 0).unwrap().0), vec![9, 2, 1, 7]);
        drop(log);
        assert!(dir.open(30).is_filled().unwrap());
    }

    #[test]
    fn projects_join_the_sources_of_each_tool() {
        let dir = TempDir::new("projects");
        let log = dir.open(30);
        let mut rows: Vec<Change> = (1..=5).map(|i| added(i, "codex/shop/cart")).collect();
        rows.push(added(6, "claude-code/shop/cart"));
        rows.push(added(7, "manual"));
        rows.push(Change {
            count: 40,
            ids: vec![],
            ..added(0, "codex/api")
        });
        log.record(&rows).unwrap();
        let groups = log.by_project(&ChangeFilter::default(), 3).unwrap();
        let seen: Vec<(&str, i64, usize)> = groups
            .iter()
            .map(|g| (g.project.as_str(), g.count, g.newest.len()))
            .collect();
        assert_eq!(
            seen,
            vec![("api", 40, 1), ("shop/cart", 6, 3), ("manual", 1, 1)]
        );
        assert_eq!(ids(&groups[1].newest), vec![6, 5, 4]);
        let one = ChangeFilter {
            project: Some("shop/cart".into()),
            ..ChangeFilter::default()
        };
        assert_eq!(log.list(&one, 10, 0).unwrap().1, 6);
    }

    #[test]
    fn old_rows_go_and_a_forgotten_memory_leaves_no_text() {
        let dir = TempDir::new("purge");
        let log = dir.open(30);
        let old = Change {
            ts: now_ms() - 40 * DAY_MS,
            ..added(1, "a/b")
        };
        let kept = Change {
            ts: now_ms() - 20 * DAY_MS,
            ..added(2, "a/b")
        };
        log.record(&[old, kept, added(3, "a/b")]).unwrap();
        drop(log);
        let log = dir.open(30);
        let all = ChangeFilter::default();
        assert_eq!(ids(&log.list(&all, 10, 0).unwrap().0), vec![3, 2]);
        log.forget(&[3]).unwrap();
        assert_eq!(ids(&log.list(&all, 10, 0).unwrap().0), vec![2]);
        let row = &log.list(&all, 1, 0).unwrap().0[0];
        assert!(!row.can_undo());
        assert_eq!(log.get(row.id).unwrap().as_ref(), Some(row));
        assert_eq!(log.get(999).unwrap(), None);
    }

    #[test]
    fn an_undone_row_cannot_be_undone_again() {
        let dir = TempDir::new("undone");
        let log = dir.open(30);
        log.record(&[Change {
            kind: "edited",
            old_text: Some("before".into()),
            ..added(4, "a/b")
        }])
        .unwrap();
        let row = log
            .list(&ChangeFilter::default(), 1, 0)
            .unwrap()
            .0
            .remove(0);
        assert!(row.can_undo());
        assert!(!row.can_redo());
        log.mark_undone(row.id, true).unwrap();
        let row = log.get(row.id).unwrap().unwrap();
        assert!(!row.can_undo() && row.can_redo() && row.undone.is_some());
        assert_eq!(row.to_json()["can_undo"], false);
        log.mark_undone(row.id, false).unwrap();
        assert!(log.get(row.id).unwrap().unwrap().can_undo());
    }
}
