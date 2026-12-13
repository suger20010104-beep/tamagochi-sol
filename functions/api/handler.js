// 다마고치 서버: 계정·저장·유저 검색·교배/분양 요청·마스터 지급 (Cloudflare Pages Functions + D1)
// Web Crypto만 써서 Cloudflare Workers와 Node에서 모두 동작해요.
const subtle = globalThis.crypto.subtle, enc = new TextEncoder();

const MASTER_NAME = '마스터';
const TOKEN_DAYS = 60;
const hexId = n => [...n].map(c => c.codePointAt(0).toString(36)).join('_');
const acctId = n => hexId(n.trim().toLowerCase());

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (status, error) => json({ error }, status);

export function makeHandler(store, env = {}) {
  const get = async key => { const v = await store.get(key, { type: 'json' }); return v ?? null; };
  const put = (key, v) => store.setJSON(key, v);
  const keys = async prefix => { const r = await store.list({ prefix }); return (r.blobs || []).map(b => b.key); };

  // ---- 암호 도구 (Web Crypto) ----
  const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64u = t => { const b = atob(t.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
  const randHex = n => toHex(crypto.getRandomValues(new Uint8Array(n)));
  const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
  const PBKDF2_ITER = 30000;   // 무료 요금제의 CPU 시간 제한(10ms)을 고려한 값이에요
  async function hashPw(pw, salt) {
    const k = await subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
    return toHex(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: PBKDF2_ITER }, k, 256));
  }
  let secretCache = null;
  async function secret() {
    if (secretCache) return secretCache;
    if (env.TG_SECRET) return (secretCache = env.TG_SECRET);
    let s = await get('secret');
    if (!s) { await put('secret', { v: randHex(32) }); s = await get('secret'); }
    return (secretCache = s.v);
  }
  async function hmac(body) {
    const k = await subtle.importKey('raw', enc.encode(await secret()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64u(await subtle.sign('HMAC', k, enc.encode(body)));
  }
  async function sign(payload) { const body = b64u(enc.encode(JSON.stringify(payload))); return body + '.' + await hmac(body); }
  async function verify(tok) {
    if (!tok || typeof tok !== 'string') return null;
    const [body, sig] = tok.split('.');
    if (!body || !sig || !same(sig, await hmac(body))) return null;
    try { const p = JSON.parse(new TextDecoder().decode(fromB64u(body))); return p.e > Date.now() ? p : null; } catch { return null; }
  }

  async function readBody(req) { try { return await req.json(); } catch { return {}; } }
  const clip = (o, max = 20000) => JSON.stringify(o).length <= max;

  return async function handler(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/(\.netlify\/functions\/api|api)\/?/, '').split('/').filter(Boolean);
    const m = req.method;
    const route = path[0] || '';

    // ---- 로그인 / 마스터 로그인 ----
    if (route === 'signup' && m === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim(), pw = String(b.pw || '');
      if (!name || name.length > 12) return err(400, '이름은 1~12글자로 해 주세요');
      if (pw.length < 4 || pw.length > 64) return err(400, '비밀번호는 4글자 이상으로 해 주세요');
      if (name === MASTER_NAME || /[\/.]/.test(name)) return err(400, '사용할 수 없는 이름이에요.');
      const key = 'acct/' + acctId(name);
      if (await get(key)) return err(409, '이미 있는 이름이에요');
      const salt = randHex(16);
      await put(key, { name, salt, hash: await hashPw(pw, salt), rec: { color: null }, v: 1, t: Date.now(), fails: 0, lock: 0 });
      return json({ ok: true, name });
    }
    if (route === 'login' && m === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim(), pw = String(b.pw || '');
      if (!name || !pw) return err(400, '이름과 비밀번호를 입력해 주세요');
      if (name === MASTER_NAME) return err(400, '사용할 수 없는 이름이에요.');
      const id = acctId(name), key = 'acct/' + id;
      const a = await get(key);
      if (!a) return err(404, '가입되지 않은 이름이에요. 회원가입을 먼저 해 주세요');
      if (a.lock && a.lock > Date.now()) return err(429, '잠시 뒤에 다시 시도해 주세요');
      const ok = same(await hashPw(pw, a.salt), a.hash);
      if (!ok) {
        a.fails = (a.fails || 0) + 1; if (a.fails >= 8) { a.lock = Date.now() + 5 * 60000; a.fails = 0; }
        await put(key, a); return err(401, '비밀번호가 달라요.');
      }
      if (a.fails || a.lock) { a.fails = 0; a.lock = 0; await put(key, a); }
      const token = await sign({ n: a.name, id, m: false, e: Date.now() + TOKEN_DAYS * 86400000 });
      return json({ token, name: a.name, rec: a.rec, v: a.v });
    }
    if (route === 'master-login' && m === 'POST') {
      const b = await readBody(req);
      const mp = env.MASTER_PW || '0000';
      if (String(b.pw || '') !== mp) return err(401, '사용할 수 없는 이름이에요.');
      return json({ token: await sign({ n: MASTER_NAME, id: 'master', m: true, e: Date.now() + 2 * 86400000 }) });
    }

    // ---- 이 아래는 로그인 필요 ----
    const auth = await verify((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
    if (!auth) return err(401, '로그인이 필요해요');
    const me = auth.n, myId = hexId(me), isMaster = !!auth.m;

    // 마스터: 회원 탈퇴시키기 (계정·가입자 목록·그 유저의 교배 요청·선물을 모두 지워요)
    if (route === 'delete-user' && m === 'POST') {
      if (!isMaster) return err(403, 'forbidden');
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      if (!name) return err(400, '탈퇴시킬 유저를 골라 주세요');
      const a = await get('acct/' + acctId(name));
      if (!a) return err(404, '그런 유저를 찾을 수 없어요');
      const oh = hexId(a.name);
      await store.delete('acct/' + acctId(name));
      await store.delete('players/' + oh);
      for (const k of await keys('req/')) { const [f, t] = k.slice(4).split('.'); if (f === oh || t === oh) await store.delete(k); }
      for (const k of await keys('gifts/')) { if (k.slice(6).split('.')[0] === oh) await store.delete(k); }
      return json({ ok: true, name: a.name });
    }

    // 마스터: 유저 닉네임 바꾸기 (계정·가입자 목록·교배 요청·선물의 이름을 함께 옮겨요. 비밀번호와 게임 기록은 그대로예요)
    if (route === 'rename' && m === 'POST') {
      if (!isMaster) return err(403, 'forbidden');
      const b = await readBody(req);
      const from = String(b.from || '').trim(), to = String(b.to || '').trim();
      if (!from) return err(400, '바꿀 유저를 골라 주세요');
      if (!to || to.length > 12) return err(400, '새 이름은 1~12글자로 해 주세요');
      if (to === MASTER_NAME || /[\/.]/.test(to)) return err(400, '사용할 수 없는 이름이에요.');
      const oldId = acctId(from), newId = acctId(to);
      const a = await get('acct/' + oldId);
      if (!a) return err(404, '그런 유저를 찾을 수 없어요');
      if (newId !== oldId && await get('acct/' + newId)) return err(409, '이미 있는 이름이에요');
      if (a.name === to) return json({ ok: true, name: to });
      const oldName = a.name, oh = hexId(oldName), nh = hexId(to);
      await put('acct/' + newId, Object.assign({}, a, { name: to }));
      if (newId !== oldId) await store.delete('acct/' + oldId);
      const pd = await get('players/' + oh);
      if (pd) { await put('players/' + nh, Object.assign({}, pd, { name: to })); if (nh !== oh) await store.delete('players/' + oh); }
      for (const k of await keys('req/')) {
        const [f, t, ...rest] = k.slice(4).split('.');
        if (f !== oh && t !== oh) continue;
        const d = await get(k); if (!d) continue;
        if (d.from === oldName) d.from = to; if (d.to === oldName) d.to = to;
        await put(`req/${f === oh ? nh : f}.${t === oh ? nh : t}.${rest.join('.')}`, d);
        await store.delete(k);
      }
      for (const k of await keys('gifts/')) {
        const [t, ...rest] = k.slice(6).split('.');
        if (t !== oh) continue;
        const d = await get(k); if (!d) continue;
        d.to = to; await put(`gifts/${nh}.${rest.join('.')}`, d); await store.delete(k);
      }
      return json({ ok: true, name: to });
    }

    // 내 계정 저장
    if (route === 'me') {
      if (isMaster) return err(403, '마스터는 저장할 게임이 없어요');
      const key = 'acct/' + auth.id, a = await get(key);
      if (!a) return err(401, '계정을 찾을 수 없어요. 이름이 바뀌었다면 새 이름으로 다시 로그인해 주세요');
      if (m === 'GET') return json({ rec: a.rec, v: a.v });
      if (m === 'PUT') {
        const b = await readBody(req);
        if (!b.rec || typeof b.rec !== 'object' || !clip(b.rec, 300000)) return err(400, '저장할 수 없는 내용이에요');
        if (b.v !== a.v) return json({ conflict: true, rec: a.rec, v: a.v }, 409);
        const next = Object.assign({}, a, { rec: b.rec, v: a.v + 1, t: Date.now() });
        if (store.setIfVersion) { if (!(await store.setIfVersion(key, next, a.v))) { const cur = await get(key); return json({ conflict: true, rec: cur.rec, v: cur.v }, 409); } }
        else await put(key, next);
        return json({ v: next.v });
      }
      return err(405, 'method');
    }

    // 한 번에 동기화: 내 요청·내 선물 (마스터는 가입자·모든 선물)
    if (route === 'sync' && m === 'GET') {
      const out = { req: [], gifts: [] };
      const rk = (await keys('req/')).filter(k => { const [f, t] = k.slice(4).split('.'); return isMaster || f === myId || t === myId; });
      for (const k of rk) { const d = await get(k); if (d) out.req.push({ id: k.split('.').pop(), d }); }
      const gk = await keys('gifts/');
      for (const k of gk) { if (!isMaster && !k.startsWith('gifts/' + myId + '.')) continue; const d = await get(k); if (d) out.gifts.push({ id: k.split('.').pop(), d }); }
      if (isMaster) {
        out.players = [];
        for (const k of await keys('players/')) { const d = await get(k); if (d) out.players.push({ id: k.slice(8), d }); }
      }
      return json(out);
    }

    // 문서 읽기·쓰기: /api/col/<컬렉션>/<id>
    if (route === 'col') {
      const col = path[1], id = path[2];
      if (!id || !/^[a-z0-9_.-]{1,80}$/i.test(id)) return err(400, 'id');
      const body = (m === 'PUT' || m === 'PATCH') ? await readBody(req) : {};
      if (!clip(body, 4000)) return err(400, '너무 커요');

      if (col === 'players') {
        const key = 'players/' + id;
        if (m === 'GET') { const d = await get(key); return json({ doc: d ? { name: d.name } : null }); }
        if (m === 'PUT') {
          if (isMaster || id !== myId) return err(403, 'forbidden');
          await put(key, { name: me, t: Date.now(), sp: +body.sp >= -1 ? +body.sp : -1, st: +body.st >= -1 ? +body.st : -1, dead: !!body.dead });
          return json({ ok: true });
        }
        return err(405, 'method');
      }

      if (col === 'req') {
        const found = (await keys('req/')).find(k => k.endsWith('.' + id));
        if (m === 'GET') {
          if (!found) return json({ doc: null });
          const [f, t] = found.slice(4).split('.'); if (!isMaster && f !== myId && t !== myId) return json({ doc: null });
          return json({ doc: await get(found) });
        }
        if (m === 'PUT') {
          if (found) return err(409, 'exists');
          if (isMaster || body.from !== me || !body.to || body.to === me) return err(403, 'forbidden');
          const to = String(body.to);
          if (!(await get('players/' + hexId(to)))) return err(404, 'no such player');
          await put(`req/${myId}.${hexId(to)}.${id}`, body);
          return json({ ok: true });
        }
        if (m === 'PATCH') {
          if (!found) return err(404, 'none');
          const [f, t] = found.slice(4).split('.'); if (f !== myId && t !== myId) return err(403, 'forbidden');
          const cur = await get(found); if (!cur) return err(404, 'none');
          for (const k of ['id', 'type', 'from', 'to']) delete body[k];
          await put(found, Object.assign(cur, body));
          return json({ ok: true });
        }
        return err(405, 'method');
      }

      if (col === 'gifts') {
        if (m === 'GET') return json({ doc: null });
        if (m === 'PUT') {
          if (!isMaster) return err(403, 'forbidden');
          const to = String(body.to || ''); if (!to) return err(400, 'to');
          await put(`gifts/${hexId(to)}.${id}`, body);
          return json({ ok: true });
        }
        if (m === 'PATCH') {
          const found = (await keys('gifts/')).find(k => k.endsWith('.' + id));
          if (!found) return err(404, 'none');
          if (!isMaster && !found.startsWith('gifts/' + myId + '.')) return err(403, 'forbidden');
          const cur = await get(found); if (!cur) return err(404, 'none');
          await put(found, Object.assign(cur, { claimed: !!body.claimed, at: Date.now() }));
          return json({ ok: true });
        }
        return err(405, 'method');
      }
      return json({ doc: null });
    }
    return err(404, 'not found');
  };
}
