import { makeHandler } from './handler.js';
import { d1Store } from './store.js';

let handler = null, boundDb = null;
export async function onRequest(context) {
  const { request, env } = context;
  if (!env.DB) return new Response(JSON.stringify({ error: 'D1 저장소(DB)가 연결되어 있지 않아요' }), { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } });
  if (!handler || boundDb !== env.DB) { boundDb = env.DB; handler = makeHandler(d1Store(env.DB), env); }
  try { return await handler(request); }
  catch (e) { console.error(e); return new Response(JSON.stringify({ error: '서버에서 문제가 생겼어요' }), { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } }); }
}
