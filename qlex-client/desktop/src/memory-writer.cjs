"use strict";

// A local database per archive. SQLite provides an OS-backed interprocess lock
// (also released on process death). Do not hold it across network requests.
const fs = require("node:fs");
const path = require("node:path");

function transaction(db, work) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = work(db);
        if (result?.then) throw new Error("QLEX 写入事务不能包含异步调用");
        db.exec("COMMIT");
        return result;
    } catch (error) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw error;
    }
}

function withArchiveWriter(paths, materialize, work) {
    let DatabaseSync;
    try { ({ DatabaseSync } = require("node:sqlite")); }
    catch { throw new Error("QLEX 写入需要支持 node:sqlite 的 Node.js 22.13+ 或 24+。请使用技能目录内的 qlex-memory 启动器。"); }
    const dir = path.dirname(paths.sessionsFile);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, "local-writer.sqlite");
    fs.closeSync(fs.openSync(file, "a", 0o600));
    const db = new DatabaseSync(file);
    try {
        db.exec("PRAGMA busy_timeout=15000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;");
        // Each prepared event is committed before touching snapshots. A crash
        // between file renames is repaired before *any* subsequent mutation.
        for (;;) {
            let drained = false;
            const result = transaction(db, () => {
                db.exec(`CREATE TABLE IF NOT EXISTS turns (
                    event TEXT PRIMARY KEY, rollup TEXT NOT NULL, payload TEXT,
                    created INTEGER NOT NULL, applied INTEGER
                );
                CREATE INDEX IF NOT EXISTS pending_turns ON turns(created) WHERE applied IS NULL;`);
                const pending = db.prepare("SELECT * FROM turns WHERE applied IS NULL ORDER BY created, rowid LIMIT 1").get();
                if (!pending) return work(db);
                materialize(paths, pending);
                db.prepare("UPDATE turns SET applied=?, payload=NULL WHERE event=?").run(Date.now(), pending.event);
                drained = true;
            });
            if (!drained) return result;
        }
    } finally {
        db.close();
    }
}

// Other processes can commit while an embedding/LLM request is in flight.
// Compare the input snapshots under the writer lock before publishing results.
function snapshotGuard(paths, files) {
    const fingerprint = () => files.map(key => {
        const stat = fs.statSync(paths[key], { throwIfNoEntry: false, bigint: true });
        return stat ? [stat.ino, stat.size, stat.mtimeNs].join(":") : "-";
    }).join("|");
    const before = fingerprint();
    return () => {
        if (before !== fingerprint()) {
            const err = new Error("QLEX 记忆库在计算期间发生变化，已取消过期结果，请重试。");
            err.code = "QLEX_STALE_SNAPSHOT";
            throw err;
        }
    };
}

module.exports = { withArchiveWriter, snapshotGuard };
