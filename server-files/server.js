// Tədbir növbələri serveri. Əlavə paketlər lazım deyil, yalnız Node.js 18+.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const PORT = process.env.PORT || 3000;
const TZ = +(process.env.TZ_OFFSET || 4); // Azərbaycan vaxtı: UTC+4 (yay vaxtı yoxdur)
const FILE = path.join(__dirname, 'data', 'data.json');
fs.mkdirSync(path.dirname(FILE), { recursive: true });

let db = { venues: [], events: [], shifts: [], reqs: [], push: [], users: [], sessions: {}, admin: null };
if (fs.existsSync(FILE)) db = Object.assign(db, JSON.parse(fs.readFileSync(FILE, 'utf8')));
const sse = new Set(); let bt = null; // { res, uid }
function bcast() { clearTimeout(bt); bt = setTimeout(() => { for (const c of sse) c.res.write('event: upd\ndata: 1\n\n'); }, 100); }
setInterval(() => { for (const c of sse) c.res.write(':hb\n\n'); }, 25000).unref();
function save(quiet) { const t = FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, FILE); if (!quiet) bcast(); }

const hash = (p, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(p, salt, 32).toString('hex');
const check = (p, h) => { const a = Buffer.from(hash(p, h.split(':')[0])), b = Buffer.from(h); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const rid = () => crypto.randomBytes(8).toString('hex');

const arg = process.argv.find(a => a.startsWith('--admin-parol='));
if (arg) { db.admin = hash(arg.slice(14)); save(); console.log('Admin parolu dəyişdirildi.'); }
else if (!db.admin) { const p = crypto.randomBytes(5).toString('hex'); db.admin = hash(p); save(); console.log('\n  ADMIN İSTİFADƏÇİ ADI: admin\n  ADMIN PAROLU: ' + p + '\n  (Bunu yazın. Dəyişmək üçün: node server.js --admin-parol=YENI_PAROL)\n'); }

// ---------- Push bildirişləri (web-push paketi lazımdır: bir dəfə "npm install")
let webpush = null; try { webpush = require('web-push'); } catch (e) { console.log('Push bildirişləri üçün bir dəfə "npm install" işlədin.'); }
if (webpush) { if (!db.vapid) { db.vapid = webpush.generateVAPIDKeys(); save(); } webpush.setVapidDetails(process.env.PUSH_CONTACT || 'mailto:admin@iticketcontrol.com', db.vapid.publicKey, db.vapid.privateKey); }
if (!db.push) db.push = [];
const fdate = d => d.split('-').reverse().join('.');
const evLine = e => e.name + ', ' + fdate(e.date) + ' ' + e.start + '–' + e.end;
const venNameOf = id => (db.venues.find(x => x.id === id) || { name: '—' }).name;
const evNameOf = id => (db.events.find(x => x.id === id) || { name: '—' }).name;
const LBL = { az: { name: 'Ad', venue: 'Məkan', date: 'Tarix', time: 'Vaxt', scanner: 'Skaner girişi', comment: 'Komment', event: 'Tədbir', changed: 'dəyişdi' }, ru: { name: 'Название', venue: 'Место', date: 'Дата', time: 'Время', scanner: 'Доступ сканера', comment: 'Комментарий', event: 'Мероприятие', changed: 'изменён' } };
const chTxt = (x, l) => (x || []).map(([k, a, b]) => LBL[l][k] + ': ' + (k === 'scanner' || k === 'comment' ? LBL[l].changed : a + ' → ' + b)).join('; ');
const TITLE = {
  az: { offer: 'Yeni təklif', newopen: 'Yeni tədbir', apply: 'Yeni müraciət', approved: 'Müraciətiniz təsdiqləndi', rejected: 'Müraciətiniz rədd edildi', revoked: 'Təklif geri alındı', removed: 'Admin sizi tədbirdən çıxardı', added: 'Admin sizi tədbirə əlavə etdi', cancel: 'Təklif ləğv edildi', evchanged: 'Tədbirdə dəyişiklik', evdeleted: 'Tədbir ləğv edildi', shiftchanged: 'Növbənizdə dəyişiklik', paid: 'Ödəniş qeyd olundu', unpaid: 'Ödəniş ləğv edildi', restored: 'Növbəniz bərpa olundu' },
  ru: { offer: 'Новое предложение', newopen: 'Новое мероприятие', apply: 'Новая заявка', approved: 'Ваша заявка одобрена', rejected: 'Ваша заявка отклонена', revoked: 'Предложение отозвано', removed: 'Админ убрал вас с мероприятия', added: 'Админ добавил вас на мероприятие', cancel: 'Предложение отменено', evchanged: 'Изменение в мероприятии', evdeleted: 'Мероприятие отменено', shiftchanged: 'Изменение в вашей смене', paid: 'Оплата отмечена', unpaid: 'Оплата отменена', restored: 'Ваша смена восстановлена' }
};
const NSH = { az: 'növbə', ru: 'смен' };
function bodyOf(kind, l, e, x) {
  if (kind === 'apply' || kind === 'cancel') return x + ': ' + evLine(e);
  if (kind === 'evchanged') return e.name + ': ' + chTxt(x, l);
  if (kind === 'shiftchanged') return e.name + ', ' + fdate(e.date) + ': ' + chTxt(x, l);
  if ((kind === 'paid' || kind === 'unpaid') && x && x.n > 1) return x.n + ' ' + NSH[l];
  return evLine(e);
}
const PAGE = { offer: 'p', newopen: 'p', rejected: 'p', revoked: 'p', removed: 'm', added: 'm', approved: 'm', evchanged: 'm', evdeleted: 'm', shiftchanged: 'm', paid: 'm', unpaid: 'm', restored: 'm', apply: 'e', cancel: 'e' };
function notify(uid, kind, ev, extra) {
  const note = { page: PAGE[kind] || 'p' };
  for (const l of ['az', 'ru']) note[l] = [TITLE[l][kind], bodyOf(kind, l, ev, extra)];
  const nd = 'event: note\ndata: ' + JSON.stringify(note) + '\n\n';
  for (const c of sse) if (c.uid === uid) c.res.write(nd); // səhifə açıqdırsa dərhal səs + xəbərdarlıq
  if (!webpush) return;
  db.push.filter(x => x.userId === uid).forEach(x => {
    const l = x.lang === 'ru' ? 'ru' : 'az';
    webpush.sendNotification(x.sub, JSON.stringify({ title: note[l][0], body: note[l][1], tag: kind + '-' + ev.id, url: '/' }), { TTL: 86400, urgency: 'high' })
      .catch(err => { if (err && (err.statusCode === 404 || err.statusCode === 410)) { db.push = db.push.filter(y => y !== x); save(true); } });
  });
}
const adminIds = () => ['admin'].concat(db.users.filter(u => u.role === 'admin').map(u => u.id));
const notifyAdmins = (kind, ev, extra) => adminIds().forEach(id => notify(id, kind, ev, extra));
const workerIds = () => db.users.filter(u => u.approved !== false && u.role !== 'admin').map(u => u.id);
const rk = q => (q.kind === 'offer' ? 'revoked' : 'removed');
const PUSH_HOSTS = /^https:\/\/([\w-]+\.)*(googleapis\.com|mozilla\.com|push\.apple\.com|notify\.windows\.com)\//;

// ---------- PWA faylları (ayrıca fayl lazım deyil)
const SW = [
  "self.addEventListener('push', function (e) {",
  "  var d = {}; try { d = e.data.json(); } catch (x) {}",
  "  e.waitUntil((async function () {",
  "    await self.registration.showNotification(d.title || 'Iticketcontrol', { body: d.body || '', tag: d.tag || 'iticket', renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', vibrate: [200, 100, 200, 100, 200], requireInteraction: true, silent: false, data: { url: d.url || '/' } });",
  "    var cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });",
  "    cl.forEach(function (c) { c.postMessage({ type: 'push' }); });",
  "  })());",
  "});",
  "self.addEventListener('notificationclick', function (e) {",
  "  e.notification.close();",
  "  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cl) {",
  "    for (var i = 0; i < cl.length; i++) { if ('focus' in cl[i]) return cl[i].focus(); }",
  "    return self.clients.openWindow((e.notification.data && e.notification.data.url) || '/');",
  "  }));",
  "});"
].join('\n');
const MANIFEST = JSON.stringify({ name: 'Iticketcontrol', short_name: 'Iticket', start_url: '/', display: 'standalone', background_color: '#2f5bea', theme_color: '#2f5bea', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }] });
function makePng(size) {
  const T = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; }
  const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (ty, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(ty), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const row = size * 3 + 1, raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, w = y / size; let c = [47, 91, 234];
    if (u > .16 && u < .84 && w > .3 && w < .7) { c = [255, 255, 255]; if (Math.hypot(u - .16, w - .5) < .08 || Math.hypot(u - .84, w - .5) < .08) c = [47, 91, 234]; if (Math.abs(u - .64) < .012 && Math.floor(w * 24) % 2 === 0) c = [47, 91, 234]; }
    const o = y * row + 1 + x * 3; raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2];
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNGS = {};

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3);
const mins = s => { const d = toMin(s.end) - toMin(s.start); return d <= 0 ? d + 1440 : d; };

// Vaxt YALNIZ serverdən götürülür (telefonun saatı nəzərə alınmır)
const now = () => { const i = new Date(Date.now() + TZ * 36e5).toISOString(); return { date: i.slice(0, 10), time: i.slice(11, 16) }; };
const endAt = (d, s, e) => (toMin(e) <= toMin(s) ? new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10) : d) + 'T' + e;
const isPast = (d, s, e) => { const n = now(); return endAt(d, s, e) <= n.date + 'T' + n.time; };

const send = (res, code, obj, headers = {}) => { res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers)); res.end(JSON.stringify(obj)); };
const bad = (res, code, http = 400) => send(res, http, { error: code }); // xəta kodları interfeysdə tərcümə olunur
const sleep = ms => new Promise(r => setTimeout(r, ms));
function readBody(req) {
  return new Promise((ok, no) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 1e5) { req.destroy(); no(); } });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } });
  });
}
function session(req) {
  const m = /(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  const s = m && db.sessions[m[1]];
  return s && s.exp > Date.now() ? Object.assign({ token: m[1] }, s) : null;
}
const cookie = (req, v, age) => `sid=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}` + (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');

const normPhone = x => { let d = String(x || '').replace(/\D/g, ''); if (/^0\d{9}$/.test(d)) d = '994' + d.slice(1); else if (/^\d{9}$/.test(d)) d = '994' + d; return d; };
const phoneOK = d => /^\d{10,15}$/.test(d);
const getEv = id => db.events.find(e => e.id === id && !e.deleted);
function validEvent(b, fixed, allowEmpty) {
  const name = String(b.name || '').trim().slice(0, 120), needed = parseInt(b.needed);
  if (!name || !DATE.test(b.date) || !TIME.test(b.start) || !TIME.test(b.end) || !(needed > 0 && needed < 10000)) return { err: 'invalid' };
  if (!db.venues.some(v => v.id === b.venueId)) return { err: 'invalid' };
  const mode = fixed || (b.mode === 'open' ? 'open' : 'offer');
  let invited = [];
  if (mode === 'offer') {
    invited = [...new Set((Array.isArray(b.invited) ? b.invited : []).filter(id => db.users.some(u => u.id === id && u.approved !== false)))];
    if (!invited.length && !allowEmpty) return { err: 'no_invitees' };
    if (invited.length > needed) return { err: 'too_many' };
  }
  let scanner = null; const sb = String(b.scanBase || '').trim(), sp = String(b.scanPass || '');
  if (sb || sp) { if (!/^[A-Za-z0-9._-]{2,40}$/.test(sb) || sp.length < 4 || sp.length > 60) return { err: 'scan_invalid' }; scanner = { base: sb, password: sp }; }
  return { v: { name, venueId: b.venueId, date: b.date, start: b.start, end: b.end, needed, mode, invited, scanner, comment: String(b.comment || '').trim().slice(0, 1000) } };
}
const clash = (x, b) => db.shifts.some(z => z.id !== x.id && !z.deleted && z.workerId === x.workerId && z.date === b.date && toMin(b.start) < toMin(z.end) && toMin(z.start) < toMin(b.end));
const stOK = (x, st) => !st || (st === 'deleted' ? !!x.deleted : !x.deleted && (st === 'paid' ? !!x.paid : st === 'unpaid' ? !x.paid : st === 'edited' ? !!x.edited : true));
const extraMin = (x, e) => { if (!e || !e.start) return 0; const es = toMin(e.start), ee = es + mins(e); let ss = toMin(x.start); if (ss < es && ee > 1440 && ss <= ee - 1440) ss += 1440; const se = ss + mins(x); return mins(x) - Math.max(0, Math.min(se, ee) - Math.max(ss, es)); };
const hm = m => (m / 60).toFixed(2).replace('.', ',');
const nextN = ev => 1 + db.reqs.filter(r => r.eventId === ev.id && r.n).reduce((m, r) => Math.max(m, r.n), 0);
const ACTIVE = ['accepted', 'approved', 'added'];
function assignN(ev) { // skaner sonradan əlavə olunarsa, əvvəl qəbul edənlərə qəbul sırası ilə nömrə verilir
  if (!ev.scanner) return;
  db.reqs.filter(r => r.eventId === ev.id && ACTIVE.includes(r.status) && !r.n).sort((a, b) => (a.decidedAt || a.at) - (b.decidedAt || b.at)).forEach(r => { r.n = nextN(ev); });
}
function setPaid(arr, paid, actor) { // ödəniş qeydi + hər işçiyə bir bildiriş
  const ws = {};
  arr.forEach(x => { if (!!x.paid !== !!paid) { x.paid = !!paid; (ws[x.workerId] = ws[x.workerId] || []).push(x); } });
  for (const uid in ws) if (uid !== actor) { const f = ws[uid][0]; notify(uid, paid ? 'paid' : 'unpaid', db.events.find(e => e.id === f.eventId) || { id: 'x', name: '—', date: f.date, start: f.start, end: f.end }, { n: ws[uid].length }); }
}
function mkShift(ev, uid, uname, start, end, reqId) {
  if (!TIME.test(start) || !TIME.test(end) || start === end) return 'invalid';
  if (isPast(ev.date, ev.start, ev.end)) return 'event_past';
  const n = now(); if (endAt(ev.date, start, end) <= n.date + 'T' + n.time) return 'shift_past';
  if (clash({ id: '', workerId: uid }, { date: ev.date, start, end })) return 'clash';
  const sh = { id: rid(), eventId: ev.id, workerId: uid, workerName: uname, date: ev.date, start, end }; if (reqId) sh.reqId = reqId;
  db.shifts.push(sh); return null;
}
const csvEsc = v => '"' + String(v).replace(/"/g, '""') + '"';
const CSV = {
  az: { h: ['İşçi', 'Tədbir', 'Məkan', 'Tarix', 'Başlama', 'Bitmə', 'Saat', 'Əlavə saat', 'Status'], act: 'Aktiv', ed: 'Dəyişdirilib', paid: 'Ödənilib', da: 'Admin silib', dw: 'İşçi silib', gone: '(silinib)' },
  ru: { h: ['Работник', 'Мероприятие', 'Место', 'Дата', 'Начало', 'Конец', 'Часы', 'Доп. часы', 'Статус'], act: 'Активна', ed: 'Изменена', paid: 'Оплачена', da: 'Удалена админом', dw: 'Удалена работником', gone: '(удалено)' }
};

const failed = {};
async function handle(req, res) {
  const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
  if (m === 'GET' && (p === '/' || p === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
  }
  if (m === 'GET' && p === '/sw.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(SW); }
  if (m === 'GET' && p === '/manifest.webmanifest') { res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(MANIFEST); }
  const mi = /^\/(icon-192|icon-512|apple-touch-icon)\.png$/.exec(p);
  if (m === 'GET' && mi) { const sz = mi[1] === 'icon-512' ? 512 : mi[1] === 'icon-192' ? 192 : 180; res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }); return res.end(PNGS[sz] || (PNGS[sz] = makePng(sz))); }
  if (!p.startsWith('/api/')) return bad(res, 'not_found', 404);
  const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
  const s = session(req);

  if (m === 'POST' && (p === '/api/login' || p === '/api/register')) {
    if ((failed[ip] || 0) >= 10) return bad(res, 'many', 429);
    const b = await readBody(req), pw = String(b.password || '');
    const fail = async () => { failed[ip] = (failed[ip] || 0) + 1; setTimeout(() => delete failed[ip], 6e5); await sleep(700); return bad(res, 'login_bad', 401); };
    let role, uid, disp;
    if (p === '/api/register') {
      const first = String(b.first || '').trim().slice(0, 40), last = String(b.last || '').trim().slice(0, 40), phone = normPhone(b.phone);
      if (!first || !last || !String(b.phone || '').trim() || !pw || !String(b.password2 || '')) return bad(res, 'reg_required');
      if (first.length < 2 || last.length < 2) return bad(res, 'reg_names');
      if (!phoneOK(phone)) return bad(res, 'reg_phone');
      if (pw.length < 6) return bad(res, 'pw_short');
      if (pw !== String(b.password2 || '')) return bad(res, 'pw_mismatch');
      if (db.users.some(u => u.phone === phone)) return bad(res, 'phone_taken');
      db.users.push({ id: rid(), first, last, name: first + ' ' + last, phone, pw: hash(pw), approved: false }); save(); return send(res, 200, { pending: true });
    }
    const login = String(b.login || '').trim();
    if (login.toLowerCase() === 'admin') {
      if (!check(pw, db.admin)) return fail();
      role = 'admin'; uid = 'admin'; disp = 'Admin';
    } else {
      const ph = normPhone(login);
      const u = db.users.find(x => x.phone ? x.phone === ph : x.name.toLowerCase() === login.toLowerCase());
      if (!u || !check(pw, u.pw)) return fail();
      if (u.approved === false) return bad(res, 'not_approved', 403);
      role = u.role === 'admin' ? 'admin' : 'worker'; uid = u.id; disp = u.name;
    }
    const token = crypto.randomBytes(24).toString('hex');
    const t0 = Date.now(); for (const k in db.sessions) if (db.sessions[k].exp < t0) delete db.sessions[k];
    db.sessions[token] = { role, uid, name: disp, exp: t0 + 30 * 864e5 }; save(true);
    return send(res, 200, { role, name: disp, id: uid }, { 'Set-Cookie': cookie(req, token, 30 * 86400) });
  }
  if (p === '/api/logout') { if (s) { delete db.sessions[s.token]; save(true); } return send(res, 200, {}, { 'Set-Cookie': cookie(req, '', 0) }); }
  if (!s) return bad(res, 'need_login', 401);
  const admin = s.role === 'admin';
  if (m === 'GET' && p === '/api/me') return send(res, 200, { role: s.role, name: s.name, id: s.uid });
  if (p === '/api/stream' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    res.write(':ok\n\n'); const cl = { res, uid: s.uid }; sse.add(cl); req.on('close', () => sse.delete(cl)); return;
  }
  if (p === '/api/push/key' && m === 'GET') return send(res, 200, { key: webpush && db.vapid ? db.vapid.publicKey : null });
  if (p === '/api/push/subscribe' && m === 'POST') {
    const b = await readBody(req), sub = b.sub;
    if (!webpush || !sub || typeof sub.endpoint !== 'string' || !sub.keys || !sub.keys.p256dh || !sub.keys.auth || !(PUSH_HOSTS.test(sub.endpoint) || process.env.PUSH_ANY)) return bad(res, 'invalid');
    db.push = db.push.filter(x => x.sub.endpoint !== sub.endpoint);
    db.push.push({ userId: s.uid, lang: b.lang === 'ru' ? 'ru' : 'az', sub: { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } } });
    save(true); return send(res, 200, {});
  }
  if (p === '/api/push/unsubscribe' && m === 'POST') {
    const b = await readBody(req); db.push = db.push.filter(x => !(x.sub.endpoint === b.endpoint && x.userId === s.uid));
    save(true); return send(res, 200, {});
  }

  if (m === 'GET' && p === '/api/data') {
    const counts = {}; db.shifts.forEach(x => { if (!x.deleted) counts[x.eventId] = (counts[x.eventId] || 0) + 1; });
    const mine = db.reqs.filter(r => r.userId === s.uid);
    const seen = e => admin || e.mode !== 'offer' || (e.invited || []).includes(s.uid) || e.released || mine.some(r => r.eventId === e.id);
    const scanOf = x => { const r = x.reqId && db.reqs.find(q => q.id === x.reqId), e = db.events.find(z => z.id === x.eventId); return !x.deleted && r && r.n && e && e.scanner ? { user: e.scanner.base + '-' + r.n, pass: e.scanner.password } : null; };
    return send(res, 200, {
      now: now(), venues: db.venues, counts,
      users: admin ? db.users.map(u => ({ id: u.id, first: u.first || u.name, last: u.last || '', name: u.name, phone: u.phone || '', approved: u.approved !== false, role: u.role === 'admin' ? 'admin' : 'worker' })) : undefined,
      events: db.events.filter(seen).map(e => { const o = Object.assign({}, e, { mode: e.mode || 'open', ended: isPast(e.date, e.start, e.end) }); if (!admin) { delete o.scanner; delete o.invited; } return o; }),
      reqs: admin ? db.reqs : mine.map(r => ({ id: r.id, eventId: r.eventId, userId: r.userId, kind: r.kind, status: r.status, start: r.start, end: r.end })),
      shifts: (admin ? db.shifts : db.shifts.filter(x => x.workerId === s.uid)).map(x => Object.assign({}, x, { scan: scanOf(x) }))
    });
  }

  // ---- tədbirlər
  const offer = (e, uid) => { const u = db.users.find(x => x.id === uid); db.reqs.push({ id: rid(), eventId: e.id, userId: uid, userName: u ? u.name : '', kind: 'offer', status: 'offered', at: Date.now() }); notify(uid, 'offer', e); };
  if (p === '/api/events' && m === 'POST') {
    if (!admin) return bad(res, 'forbidden', 403);
    const vr = validEvent(await readBody(req)); if (vr.err) return bad(res, vr.err);
    const e = Object.assign({ id: rid() }, vr.v); db.events.push(e);
    if (e.mode === 'offer') e.invited.forEach(uid => offer(e, uid)); else workerIds().forEach(uid => notify(uid, 'newopen', e)); // ümumi tədbir hamıya push
    save(); return send(res, 200, {});
  }
  let r = /^\/api\/events\/(\w+)\/add$/.exec(p);
  if (r && m === 'POST') { // admin işçini (sistemdə olan və ya olmayan) razılığı olmadan tədbirə əlavə edir
    if (!admin) return bad(res, 'forbidden', 403);
    const ev = getEv(r[1]), b = await readBody(req);
    let u = null, guest = false;
    if (b.guest) { const gn = String(b.guest).trim().slice(0, 60); if (gn.length < 2) return bad(res, 'invalid'); u = { id: 'g' + crypto.createHash('sha1').update(gn.toLowerCase()).digest('hex').slice(0, 12), name: gn }; guest = true; }
    else u = db.users.find(x => x.id === b.userId && x.approved !== false);
    if (!ev || !u) return bad(res, 'not_found', 404);
    if (db.shifts.some(x => x.eventId === ev.id && x.workerId === u.id && !x.deleted)) return bad(res, 'req_exists');
    const start = b.start || ev.start, end = b.end || ev.end;
    let q = db.reqs.find(z => z.eventId === ev.id && z.userId === u.id);
    const qid = q ? q.id : rid();
    const er = mkShift(ev, u.id, u.name, start, end, qid); if (er) return bad(res, er);
    if (q) Object.assign(q, { status: 'added', start, end }); else { q = { id: qid, eventId: ev.id, userId: u.id, userName: u.name, kind: guest ? 'guest' : 'admin', status: 'added', start, end, at: Date.now() }; db.reqs.push(q); }
    q.decidedAt = Date.now(); if (ev.scanner && !q.n) q.n = nextN(ev);
    if (!guest) notify(u.id, 'added', ev);
    save(); return send(res, 200, {});
  }
  r = /^\/api\/events\/(\w+)\/pay$/.exec(p);
  if (r && m === 'POST') { // bir kliklə tədbirin bütün işçilərinə ödəniş qeydi
    if (!admin) return bad(res, 'forbidden', 403);
    const ev = db.events.find(e => e.id === r[1]); if (!ev) return bad(res, 'not_found', 404);
    const b = await readBody(req);
    setPaid(db.shifts.filter(x => x.eventId === ev.id && !x.deleted), !!b.paid, s.uid);
    save(); return send(res, 200, {});
  }
  r = /^\/api\/events\/(\w+)$/.exec(p);
  if (r && (m === 'PUT' || m === 'DELETE')) {
    if (!admin) return bad(res, 'forbidden', 403);
    const e = db.events.find(x => x.id === r[1] && !x.deleted); if (!e) return bad(res, 'not_found', 404);
    const affected = () => [...new Set(db.reqs.filter(q => q.eventId === e.id && ['offered', 'pending'].concat(ACTIVE).includes(q.status)).map(q => q.userId))];
    if (m === 'DELETE') {
      const users = affected();
      e.deleted = true; db.shifts.forEach(x => { if (x.eventId === e.id && !x.deleted) x.deleted = 'admin'; });
      users.forEach(uid => notify(uid, 'evdeleted', e));
    } else {
      const mode = e.mode || 'open', b = await readBody(req);
      const keep = new Set(db.reqs.filter(q => q.eventId === e.id && q.kind === 'offer' && q.status !== 'offered').map(q => q.userId));
      const vr = validEvent(b, mode, keep.size > 0); if (vr.err) return bad(res, vr.err);
      const want = new Set([...vr.v.invited, ...keep]);
      if (mode === 'offer') {
        const act = [...want].filter(uid => { const q = db.reqs.find(z => z.eventId === e.id && z.userId === uid && z.kind === 'offer'); return !q || !['declined', 'cancelled', 'revoked'].includes(q.status); });
        if (act.length > vr.v.needed) return bad(res, 'too_many');
      }
      const before = affected(), old = { name: e.name, venueId: e.venueId, date: e.date, start: e.start, end: e.end, sc: JSON.stringify(e.scanner || null), cm: e.comment || '' };
      Object.assign(e, vr.v);
      if (old.date !== e.date) db.shifts.forEach(x => { if (x.eventId === e.id) x.date = e.date; }); // tarix dəyişəndə yazılmış növbələr də köçür
      if (mode === 'offer') {
        db.reqs = db.reqs.filter(q => !(q.eventId === e.id && q.kind === 'offer' && q.status === 'offered' && !want.has(q.userId)));
        want.forEach(uid => { if (!db.reqs.some(q => q.eventId === e.id && q.userId === uid)) offer(e, uid); });
        e.invited = [...want];
      }
      assignN(e);
      const ch = [];
      if (old.name !== e.name) ch.push(['name', old.name, e.name]);
      if (old.venueId !== e.venueId) ch.push(['venue', venNameOf(old.venueId), venNameOf(e.venueId)]);
      if (old.date !== e.date) ch.push(['date', fdate(old.date), fdate(e.date)]);
      if (old.start !== e.start || old.end !== e.end) ch.push(['time', old.start + '–' + old.end, e.start + '–' + e.end]);
      if (old.sc !== JSON.stringify(e.scanner || null)) ch.push(['scanner', '', '']);
      if (old.cm !== (e.comment || '')) ch.push(['comment', '', '']);
      if (ch.length) before.forEach(uid => notify(uid, 'evchanged', e, ch)); // yalnız bu tədbirlə bağlı işçilərə
    }
    save(); return send(res, 200, {});
  }

  // ---- növbələr
  if (p === '/api/shifts' && m === 'POST') {
    if (!admin) return bad(res, 'forbidden', 403); // işçilər yalnız təklif/müraciət yolu ilə yazılır
    const b = await readBody(req), ev = getEv(b.eventId);
    if (!ev || !DATE.test(b.date)) return bad(res, 'invalid');
    if (b.date !== ev.date) return bad(res, 'date_mismatch');
    const er = mkShift(ev, s.uid, s.name, b.start, b.end, null); if (er) return bad(res, er);
    save(); return send(res, 200, {});
  }
  if (p === '/api/requests' && m === 'POST') { // ümumi tədbirə müraciət
    if (admin) return bad(res, 'forbidden', 403);
    const b = await readBody(req), ev = getEv(b.eventId);
    if (!ev || !((ev.mode || 'open') === 'open' || ev.released) || !TIME.test(b.start) || !TIME.test(b.end) || b.start === b.end) return bad(res, 'invalid');
    if (isPast(ev.date, ev.start, ev.end)) return bad(res, 'event_past');
    if (db.reqs.some(q => q.eventId === ev.id && q.userId === s.uid)) return bad(res, 'req_exists');
    db.reqs.push({ id: rid(), eventId: ev.id, userId: s.uid, userName: s.name, kind: 'apply', status: 'pending', start: b.start, end: b.end, at: Date.now() });
    notifyAdmins('apply', ev, s.name);
    save(); return send(res, 200, {});
  }
  r = /^\/api\/requests\/(\w+)(?:\/(respond|decide|revoke))?$/.exec(p);
  if (r) {
    const q = db.reqs.find(z => z.id === r[1]); if (!q) return bad(res, 'not_found', 404);
    const ev = getEv(q.eventId);
    if (m === 'DELETE') {
      if (admin) { // admin siyahıdan işçini silir: aktivdirsə geri alınır, deyilsə qeyd silinir
        const sh = db.shifts.find(z => z.reqId === q.id && !z.deleted), evx = db.events.find(e => e.id === q.eventId && !e.deleted);
        if (sh) { if (sh.paid) return bad(res, 'locked', 403); sh.deleted = 'admin'; q.status = 'revoked'; q.decidedAt = Date.now(); if (evx) notify(q.userId, rk(q), evx); }
        else {
          const was = q.status; db.reqs = db.reqs.filter(z => z !== q);
          if (evx && q.kind === 'offer') evx.invited = (evx.invited || []).filter(i => i !== q.userId);
          if (evx && (was === 'offered' || was === 'pending')) notify(q.userId, was === 'pending' ? 'rejected' : rk(q), evx);
        }
        save(); return send(res, 200, {});
      }
      if (q.userId !== s.uid || q.kind !== 'apply' || q.status !== 'pending') return bad(res, 'not_found', 404); // işçi gözləyən müraciətini geri götürür
      db.reqs = db.reqs.filter(z => z !== q); save(); return send(res, 200, {});
    }
    if (m === 'POST' && r[2] === 'respond') { // işçi təklifi qəbul / rədd edir
      if (q.userId !== s.uid || q.kind !== 'offer' || q.status !== 'offered' || !ev) return bad(res, 'not_found', 404);
      const b = await readBody(req);
      if (!b.accept) { q.status = 'declined'; q.decidedAt = Date.now(); ev.released = true; save(); return send(res, 200, {}); }
      const er = mkShift(ev, s.uid, s.name, b.start, b.end, q.id); if (er) return bad(res, er);
      Object.assign(q, { status: 'accepted', start: b.start, end: b.end, decidedAt: Date.now() }); if (ev.scanner) q.n = nextN(ev);
      save(); return send(res, 200, {});
    }
    if (m === 'POST' && r[2] === 'revoke') { // admin qəbul edilmiş təklifi / təsdiqlənmiş müraciəti geri alır
      if (!admin) return bad(res, 'forbidden', 403);
      if (!ACTIVE.includes(q.status)) return bad(res, 'not_found', 404);
      const sh = db.shifts.find(z => z.reqId === q.id && !z.deleted);
      if (sh && sh.paid) return bad(res, 'locked', 403);
      if (sh) sh.deleted = 'admin';
      q.status = 'revoked'; q.decidedAt = Date.now();
      const e2 = db.events.find(e => e.id === q.eventId); if (e2) notify(q.userId, rk(q), e2);
      save(); return send(res, 200, {});
    }
    if (m === 'POST' && r[2] === 'decide') { // admin müraciəti təsdiqləyir / rədd edir
      if (!admin) return bad(res, 'forbidden', 403);
      if (q.kind !== 'apply' || q.status !== 'pending') return bad(res, 'not_found', 404);
      const b = await readBody(req);
      if (!b.approve) { q.status = 'rejected'; q.decidedAt = Date.now(); if (ev) notify(q.userId, 'rejected', ev); save(); return send(res, 200, {}); }
      if (!ev) return bad(res, 'not_found', 404);
      const er = mkShift(ev, q.userId, q.userName, q.start, q.end, q.id); if (er) return bad(res, er);
      Object.assign(q, { status: 'approved', decidedAt: Date.now() }); if (ev.scanner) q.n = nextN(ev);
      notify(q.userId, 'approved', ev);
      save(); return send(res, 200, {});
    }
    return bad(res, 'not_found', 404);
  }
  if (p === '/api/shifts/pay' && m === 'POST') {
    if (!admin) return bad(res, 'forbidden', 403);
    const b = await readBody(req), ids = Array.isArray(b.ids) ? b.ids : [];
    setPaid(db.shifts.filter(x => ids.includes(x.id) && !x.deleted), !!b.paid, s.uid);
    save(); return send(res, 200, {});
  }
  r = /^\/api\/shifts\/(\w+)\/restore$/.exec(p);
  if (r && m === 'POST') {
    if (!admin) return bad(res, 'forbidden', 403);
    const x = db.shifts.find(z => z.id === r[1]);
    if (!x || !x.deleted) return bad(res, 'not_found', 404);
    if (!db.events.some(e => e.id === x.eventId && !e.deleted)) return bad(res, 'locked', 403);
    delete x.deleted;
    const q1 = x.reqId && db.reqs.find(z => z.id === x.reqId); if (q1 && (q1.status === 'revoked' || q1.status === 'cancelled')) q1.status = q1.kind === 'offer' ? 'accepted' : q1.kind === 'admin' ? 'added' : 'approved';
    const evr = db.events.find(e => e.id === x.eventId); if (evr && x.workerId !== s.uid) notify(x.workerId, 'restored', evr);
    save(); return send(res, 200, {});
  }
  r = /^\/api\/shifts\/(\w+)$/.exec(p);
  if (r && m === 'PUT') {
    if (!admin) return bad(res, 'forbidden', 403);
    const x = db.shifts.find(z => z.id === r[1] && !z.deleted); if (!x) return bad(res, 'not_found', 404);
    const b = await readBody(req);
    if (!db.events.some(e => e.id === b.eventId && !e.deleted) || !DATE.test(b.date) || !TIME.test(b.start) || !TIME.test(b.end) || b.start === b.end) return bad(res, 'invalid');
    if (clash(x, b)) return bad(res, 'clash');
    const old = { eventId: x.eventId, date: x.date, start: x.start, end: x.end }, ch = [];
    Object.assign(x, { eventId: b.eventId, date: b.date, start: b.start, end: b.end, edited: true });
    const ne = db.events.find(e => e.id === x.eventId);
    if (old.eventId !== x.eventId) ch.push(['event', evNameOf(old.eventId), ne.name]);
    if (old.date !== x.date) ch.push(['date', fdate(old.date), fdate(x.date)]);
    if (old.start !== x.start || old.end !== x.end) ch.push(['time', old.start + '–' + old.end, x.start + '–' + x.end]);
    if (ch.length && x.workerId !== s.uid) notify(x.workerId, 'shiftchanged', ne, ch);
    save(); return send(res, 200, {});
  }
  if (r && m === 'DELETE') { // silinmə həmişə "yumşaq"dır: qeyd qalır, status "silinib" olur
    const x = db.shifts.find(z => z.id === r[1]);
    if (!x || x.deleted || !(admin || x.workerId === s.uid)) return bad(res, 'not_found', 404);
    if (!admin && (x.edited || x.paid)) return bad(res, 'locked', 403);
    x.deleted = admin ? 'admin' : 'worker';
    const q0 = x.reqId && db.reqs.find(z => z.id === x.reqId), e0 = db.events.find(e => e.id === x.eventId);
    if (q0) { q0.status = admin ? 'revoked' : 'cancelled'; if (!admin && q0.kind === 'offer' && e0) e0.released = true; } // işçinin imtina etdiyi yer ümumiyə açılır
    if (e0) { if (admin && x.workerId !== s.uid) notify(x.workerId, q0 ? rk(q0) : 'removed', e0); if (!admin) notifyAdmins('cancel', e0, x.workerName); }
    save(); return send(res, 200, {});
  }

  // ---- məkanlar
  if (p === '/api/venues' && m === 'POST') {
    if (!admin) return bad(res, 'forbidden', 403);
    const name = String((await readBody(req)).name || '').trim().slice(0, 120);
    if (!name) return bad(res, 'venue_name');
    if (db.venues.some(v => v.name.toLowerCase() === name.toLowerCase())) return bad(res, 'venue_dup');
    db.venues.push({ id: rid(), name }); save(); return send(res, 200, {});
  }
  r = /^\/api\/venues\/(\w+)$/.exec(p);
  if (r && m === 'DELETE') {
    if (!admin) return bad(res, 'forbidden', 403);
    if (db.events.some(e => !e.deleted && e.venueId === r[1])) return bad(res, 'venue_used');
    db.venues = db.venues.filter(v => v.id !== r[1]); save(); return send(res, 200, {});
  }

  // ---- işçilər
  if (p === '/api/users' && m === 'POST') { // admin yeni istifadəçi yaradır (işçi və ya admin)
    if (!admin) return bad(res, 'forbidden', 403);
    const b = await readBody(req), pw = String(b.password || '');
    const first = String(b.first || '').trim().slice(0, 40), last = String(b.last || '').trim().slice(0, 40), phone = normPhone(b.phone);
    if (!first || !last || !String(b.phone || '').trim() || !pw) return bad(res, 'reg_required');
    if (first.length < 2 || last.length < 2) return bad(res, 'reg_names');
    if (!phoneOK(phone)) return bad(res, 'reg_phone');
    if (pw.length < 6) return bad(res, 'pw_short');
    if (db.users.some(u => u.phone === phone)) return bad(res, 'phone_taken');
    db.users.push({ id: rid(), first, last, name: first + ' ' + last, phone, pw: hash(pw), approved: true, role: b.role === 'admin' ? 'admin' : 'worker' });
    save(); return send(res, 200, {});
  }
  r = /^\/api\/users\/(\w+)(?:\/(approve|password))?$/.exec(p);
  if (r) {
    if (!admin) return bad(res, 'forbidden', 403);
    const i = db.users.findIndex(u => u.id === r[1]); if (i < 0) return bad(res, 'not_found', 404);
    const kill = () => { for (const k in db.sessions) if (db.sessions[k].uid === r[1]) delete db.sessions[k]; };
    if (m === 'POST' && r[2] === 'approve') db.users[i].approved = true;
    else if (m === 'POST' && r[2] === 'password') { const pw = String((await readBody(req)).password || ''); if (pw.length < 6) return bad(res, 'pw_short'); db.users[i].pw = hash(pw); kill(); }
    else if (m === 'DELETE') { if (r[1] === s.uid) return bad(res, 'self'); kill(); db.push = db.push.filter(x => x.userId !== r[1]); db.users.splice(i, 1); }
    else return bad(res, 'not_found', 404);
    save(); return send(res, 200, {});
  }

  // ---- CSV hesabat
  if (p === '/api/report.csv' && m === 'GET') {
    if (!admin) return bad(res, 'forbidden', 403);
    const q = k => url.searchParams.get(k) || '', C = CSV[q('lang')] || CSV.az;
    const from = q('from') || '0000', to = q('to') || '9999', w = q('worker').toLowerCase(), fe = q('event'), fv = q('venue'), st = q('status');
    const evo = id => db.events.find(e => e.id === id) || {};
    const ven = id => (db.venues.find(v => v.id === evo(id).venueId) || { name: '' }).name;
    const rows = db.shifts.filter(x => x.date >= from && x.date <= to && (!fe || x.eventId === fe) && (!w || x.workerName.toLowerCase().includes(w)) && (!fv || evo(x.eventId).venueId === fv) && stOK(x, st))
      .sort((a, b) => q('sort') === 'event' ? (a.date + a.start + a.eventId).localeCompare(b.date + b.start + b.eventId) || a.workerName.localeCompare(b.workerName) : a.workerName.localeCompare(b.workerName) || (a.date + a.start).localeCompare(b.date + b.start));
    const stat = x => x.deleted ? (x.deleted === 'admin' ? C.da : C.dw) : [x.edited && C.ed, x.paid && C.paid].filter(Boolean).join(', ') || C.act;
    const out = [C.h.join(';')].concat(rows.map(x => [x.workerName, evo(x.eventId).name || C.gone, ven(x.eventId), x.date, x.start, x.end, x.deleted ? '0' : hm(mins(x)), x.deleted ? '0' : hm(extraMin(x, evo(x.eventId))), stat(x)].map(csvEsc).join(';')));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="hesabat.csv"' });
    return res.end('\ufeff' + out.join('\r\n'));
  }
  bad(res, 'not_found', 404);
}
http.createServer((req, res) => handle(req, res).catch(() => { if (!res.headersSent) bad(res, 'server', 500); }))
  .listen(PORT, () => console.log('Server işləyir: http://localhost:' + PORT));
