// Cloudflare D1(SQLite)를 "키-값 저장소"처럼 쓰는 어댑터
export function d1Store(db) {
  let ready = null;
  const init = () => ready || (ready = db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run());
  return {
    async get(key) { await init(); const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(key).first(); return r ? JSON.parse(r.v) : null; },
    async setJSON(key, val) { await init(); await db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(key, JSON.stringify(val)).run(); },
    // 계정 저장용: 버전이 기대한 값일 때만 바꿔요 (두 기기가 동시에 저장해도 안전)
    async setIfVersion(key, val, expectV) {
      await init();
      const r = await db.prepare("UPDATE kv SET v = ? WHERE k = ? AND json_extract(v, '$.v') = ?").bind(JSON.stringify(val), key, expectV).run();
      return (r.meta && r.meta.changes) > 0;
    },
    async delete(key) { await init(); await db.prepare('DELETE FROM kv WHERE k = ?').bind(key).run(); },
    async list({ prefix }) {
      await init();
      const r = await db.prepare('SELECT k FROM kv WHERE k >= ? AND k < ?').bind(prefix, prefix + '￿').all();
      return { blobs: (r.results || []).map(x => ({ key: x.k })) };
    },
  };
}
