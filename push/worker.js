/* Tagwerk Push-Server
   Läuft als Cloudflare Worker im eigenen Konto. Er merkt sich, wann welche Erinnerung fällig ist,
   und schickt sie pünktlich als verschlüsselte Push-Nachricht an das Gerät.
   Braucht: einen KV-Speicher, eingebunden unter dem Namen KV, und einen Zeitplan "* * * * *" (jede Minute).
   Schlüssel und Verbindungscode erzeugt der Server beim ersten Aufruf selbst. */

const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
const json = (data, status) => new Response(JSON.stringify(data), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS) });
const STALE = 30 * 60 * 1000;      // Erinnerungen, die mehr als 30 Minuten überfällig sind, werden nicht mehr nachgeholt
const PER_RUN = 3;                 // höchstens so viele Nachrichten pro Minute, der Rest folgt in der nächsten

async function config(env, create, origin) {
  let c = await env.KV.get('cfg', 'json');
  if (!c && create) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    c = { pub: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), priv: await crypto.subtle.exportKey('jwk', pair.privateKey), token: b64u(crypto.getRandomValues(new Uint8Array(24))), claimed: false, made: Date.now(), sub: origin || '' };
    await env.KV.put('cfg', JSON.stringify(c));
  }
  return c;
}
async function deviceId(endpoint) { return b64u(await crypto.subtle.digest('SHA-256', enc.encode(endpoint))).slice(0, 22); }
function same(a, b) { a = String(a || ''); b = String(b || ''); let diff = a.length ^ b.length; for (let i = 0; i < a.length && i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }

/* Absender-Nachweis für den Push-Dienst (VAPID, RFC 8292). Der Nachweis gilt 12 Stunden und wird so lange wiederverwendet. */
const jwtCache = {};
async function vapid(cfg, endpoint) {
  const aud = new URL(endpoint).origin, now = Math.floor(Date.now() / 1000), hit = jwtCache[aud];
  if (hit && hit.exp - now > 3600) return hit.header;
  const key = await crypto.subtle.importKey('jwk', cfg.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const exp = now + 12 * 3600, head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), body = b64u(enc.encode(JSON.stringify({ aud, exp, sub: cfg.sub || 'https://tagwerk.invalid' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  const header = 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + cfg.pub;
  jwtCache[aud] = { exp, header };
  return header;
}
/* Verschlüsselung des Inhalts für genau dieses Gerät (RFC 8291, aes128gcm) */
async function encrypt(sub, text) {
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth), salt = crypto.getRandomValues(new Uint8Array(16));
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const peer = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, pair.privateKey, 256);
  const hkdf = async (ikm, s, info, bits) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
  const ikm = await hkdf(secret, auth, join(enc.encode('WebPush: info\0'), uaPub, asPub), 256);
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 128), nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 96);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(enc.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, asPub.length]), asPub, cipher);
}
async function push(cfg, sub, payload) {
  const body = await encrypt(sub, JSON.stringify(payload));
  const res = await fetch(sub.endpoint, { method: 'POST', body, headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high', Authorization: await vapid(cfg, sub.endpoint) } });
  return res.status;
}

const text = (x, max) => String(x == null ? '' : x).slice(0, max);
function cleanList(list) {
  const now = Date.now();
  return (Array.isArray(list) ? list : []).filter(r => r && typeof r.at === 'number' && isFinite(r.at) && r.at > now - STALE && r.id && r.title)
    .map(r => ({ id: text(r.id, 90), at: Math.round(r.at), title: text(r.title, 120), body: text(r.body, 200), url: text(r.url, 200) })).sort((a, b) => a.at - b.at).slice(0, 400);
}
const due = (dev, now) => dev.list.filter(r => r.at <= now && r.at > now - STALE);
async function addDevice(env, id, on) {
  const idx = (await env.KV.get('idx', 'json')) || [], has = idx.includes(id);
  if (on && !has) await env.KV.put('idx', JSON.stringify(idx.concat(id)));
  if (!on && has) await env.KV.put('idx', JSON.stringify(idx.filter(x => x !== id)));
}

async function sync(request, env, origin) {
  const cfg = await config(env, false), data = await request.json().catch(() => null);
  if (!cfg) return json({ ok: false, error: 'Der Server ist noch nicht eingerichtet. Öffne zuerst seine Adresse im Browser und versuch es in einer Minute noch einmal.' }, 503);
  if (!data || !same(data.token, cfg.token)) return json({ ok: false, error: 'Der Verbindungscode stimmt nicht.' }, 401);
  const sub = data.sub;
  if (!sub || !/^https:\/\//.test(sub.endpoint || '') || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json({ ok: false, error: 'Die Anmeldung des Geräts fehlt oder ist unvollständig.' }, 400);
  const id = await deviceId(sub.endpoint), list = cleanList(data.reminders);
  // Die Liste der Erinnerungen schreibt nur diese Stelle, die Sendevermerke nur der Zeitplan: So überschreibt keiner den anderen.
  await env.KV.put('dev:' + id, JSON.stringify({ sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, list, updated: Date.now() }));
  await addDevice(env, id, true);
  if (!cfg.claimed || cfg.sub !== origin) { cfg.claimed = true; cfg.sub = origin; await env.KV.put('cfg', JSON.stringify(cfg)); }
  const now = Date.now(), next = list.find(r => r.at > now);
  return json({ ok: true, count: list.length, next: next ? next.at : 0 });
}
async function test(request, env) {
  const cfg = await config(env, false), data = await request.json().catch(() => null);
  if (!cfg || !data || !same(data.token, cfg.token)) return json({ ok: false, error: 'Der Verbindungscode stimmt nicht.' }, 401);
  if (!data.sub || !/^https:\/\//.test(data.sub.endpoint || '') || !data.sub.keys) return json({ ok: false, error: 'Die Anmeldung des Geräts fehlt.' }, 400);
  const status = await push(cfg, data.sub, { t: 'Tagwerk ist verbunden', b: 'So sehen deine Erinnerungen aus.', u: './', g: 'test' }).catch(() => 0);
  return json({ ok: status >= 200 && status < 300, status });
}
async function forget(request, env) {
  const cfg = await config(env, false), data = await request.json().catch(() => null);
  if (!cfg || !data || !same(data.token, cfg.token)) return json({ ok: false }, 401);
  const id = await deviceId(String(data.endpoint || ''));
  await env.KV.delete('dev:' + id); await env.KV.delete('sent:' + id); await addDevice(env, id, false);
  return json({ ok: true });
}

async function tick(env) {
  const now = Date.now(), idx = (await env.KV.get('idx', 'json')) || [];
  const last = Number(await env.KV.get('tick')) || 0;
  if (now - last > 30 * 60 * 1000) await env.KV.put('tick', String(now));          // zeigt auf der Statusseite, dass der Zeitplan läuft
  let cfg = null, count = 0;
  for (const id of idx) {
    const dev = await env.KV.get('dev:' + id, 'json');
    if (!dev) { await addDevice(env, id, false); continue; }
    const open = due(dev, now); if (!open.length) continue;
    const sent = (await env.KV.get('sent:' + id, 'json')) || {};
    let changed = false, gone = false;
    for (const r of open) {
      const k = r.id + '@' + r.at;
      if (sent[k]) continue;
      if (count >= PER_RUN) break;
      cfg = cfg || await config(env, false); if (!cfg) return 0;
      const status = await push(cfg, dev.sub, { t: r.title, b: r.body, u: r.url || './', g: r.id }).catch(() => 0);
      count++;
      if (status === 404 || status === 410) { gone = true; break; }                  // das Gerät hat sich abgemeldet
      if ((status >= 200 && status < 300) || r.at <= now - 5 * 60 * 1000) { sent[k] = r.at; changed = true; }   // nach fünf Minuten Fehlversuchen aufgeben
    }
    if (gone) { await env.KV.delete('dev:' + id); await env.KV.delete('sent:' + id); await addDevice(env, id, false); continue; }
    if (changed) { Object.keys(sent).forEach(k => { if (sent[k] < now - 2 * 864e5) delete sent[k]; }); await env.KV.put('sent:' + id, JSON.stringify(sent)); }
  }
  return count;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function page(title, body) {
  return new Response('<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Tagwerk Push-Server</title>' +
    '<style>body{font:17px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#efe4cb;color:#1b2d43}main{max-width:560px;margin:0 auto;background:#fbf5e6;border-radius:24px;padding:24px}h1{font-size:22px;margin:0 0 12px}' +
    'input{width:100%;box-sizing:border-box;font:15px ui-monospace,monospace;padding:12px;border:2px solid #dfd2b5;border-radius:12px;background:#fff}button{margin-top:12px;font:600 17px system-ui;padding:12px 24px;border:0;border-radius:999px;background:#1f7a72;color:#fff}' +
    '.ok{color:#1f7a72;font-weight:600}.warn{color:#b84a1e;font-weight:600}li{margin:6px 0}</style><main><h1>' + esc(title) + '</h1>' + body + '</main></html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
async function home(env, origin) {
  if (!env.KV) return page('Fast fertig: Der Speicher fehlt noch', '<p class="warn">Der Server findet seinen Speicher nicht.</p><p>Öffne im Cloudflare-Dashboard diesen Worker, gehe auf <b>Bindings</b>, wähle <b>Add binding</b> und <b>KV namespace</b>. Als Variablennamen trägst du <b>KV</b> ein (zwei Großbuchstaben) und wählst deinen Speicher aus. Danach lädst du diese Seite neu.</p>');
  const cfg = await config(env, true, origin), last = Number(await env.KV.get('tick')) || 0, mins = Math.round((Date.now() - last) / 60000);
  const cron = last && mins < 70 ? '<p class="ok">Der Zeitplan läuft (zuletzt vor ' + mins + ' Minuten).</p>'
    : '<p class="warn">Der Zeitplan ist noch nicht gelaufen.</p><p>Falls du ihn schon eingetragen hast: Es kann bis zu 15 Minuten dauern, bis er startet. Sonst im Worker unter <b>Settings</b>, <b>Triggers</b> einen <b>Cron Trigger</b> mit <b>* * * * *</b> anlegen.</p>';
  if (cfg.claimed) return page('Der Push-Server läuft', cron + '<p class="ok">Tagwerk ist verbunden.</p><p>Der Verbindungscode wird hier nicht mehr angezeigt. Für ein weiteres Gerät findest du ihn in Tagwerk unter „Benachrichtigungen“.</p>');
  const code = origin + '#' + cfg.token;
  return page('Der Push-Server läuft', cron + '<p>Das ist dein Verbindungscode. Kopiere ihn und füge ihn in Tagwerk unter „Benachrichtigungen“ ein. Gib ihn nicht weiter: Wer ihn kennt, kann dir Nachrichten schicken.</p>' +
    '<input id="c" readonly value="' + esc(code) + '" onfocus="this.select()"><button onclick="navigator.clipboard.writeText(document.getElementById(\'c\').value).then(()=>{this.textContent=\'Kopiert\'})">Code kopieren</button>' +
    '<p>Sobald sich Tagwerk verbunden hat, verschwindet der Code von dieser Seite.</p>');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), origin = url.origin;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
      if (request.method === 'GET' && url.pathname === '/') return await home(env, origin);
      if (!env.KV) return json({ ok: false, error: 'Der Speicher ist noch nicht eingebunden.' }, 503);
      if (request.method === 'GET' && url.pathname === '/key') { const cfg = await config(env, false); return cfg ? json({ ok: true, key: cfg.pub }) : json({ ok: false, error: 'Der Server ist noch nicht eingerichtet. Öffne zuerst seine Adresse im Browser.' }, 503); }
      if (request.method === 'POST' && url.pathname === '/sync') return await sync(request, env, origin);
      if (request.method === 'POST' && url.pathname === '/test') return await test(request, env);
      if (request.method === 'POST' && url.pathname === '/forget') return await forget(request, env);
      return json({ ok: false, error: 'Unbekannte Adresse.' }, 404);
    } catch (e) { return json({ ok: false, error: 'Serverfehler: ' + (e && e.message ? e.message : 'unbekannt') }, 500); }
  },
  async scheduled(event, env, ctx) {
    if (!env.KV) return;
    ctx.waitUntil(tick(env));
  }
};
