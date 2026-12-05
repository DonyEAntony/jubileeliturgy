'use strict';
// Minimal express-session store backed by the app's node:sqlite database.
module.exports = function (session) {
  class SqliteSessionStore extends session.Store {
    constructor(db, { cleanupMs = 15 * 60 * 1000 } = {}) {
      super();
      this.db = db;
      db.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expire INTEGER NOT NULL)');
      this.q = {
        get: db.prepare('SELECT sess FROM sessions WHERE sid = ? AND expire > ?'),
        set: db.prepare('INSERT INTO sessions (sid, sess, expire) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire'),
        touch: db.prepare('UPDATE sessions SET expire = ? WHERE sid = ?'),
        destroy: db.prepare('DELETE FROM sessions WHERE sid = ?'),
        clear: db.prepare('DELETE FROM sessions WHERE expire <= ?'),
      };
      this.timer = setInterval(() => { try { this.q.clear.run(Date.now()); } catch (_) {} }, cleanupMs);
      this.timer.unref();
    }
    expiry(sess) {
      const ms = sess && sess.cookie && sess.cookie.maxAge ? sess.cookie.maxAge : 24 * 60 * 60 * 1000;
      return Date.now() + ms;
    }
    get(sid, cb) {
      try { const row = this.q.get.get(sid, Date.now()); cb(null, row ? JSON.parse(row.sess) : null); } catch (e) { cb(e); }
    }
    set(sid, sess, cb) {
      try { this.q.set.run(sid, JSON.stringify(sess), this.expiry(sess)); cb && cb(null); } catch (e) { cb && cb(e); }
    }
    touch(sid, sess, cb) {
      try { this.q.touch.run(this.expiry(sess), sid); cb && cb(null); } catch (e) { cb && cb(e); }
    }
    destroy(sid, cb) {
      try { this.q.destroy.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
    }
  }
  return SqliteSessionStore;
};
