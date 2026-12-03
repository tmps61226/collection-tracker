// 收藏櫃 LINE 查詢機器人（Cloudflare Worker）
// 在官方帳號打關鍵字就回覆（回覆訊息不算 LINE 免費額度）。只回覆主人（LINE_USER），其他人傳訊息機器人不理，你仍可在官方帳號後台手動聊天。
// Cloudflare 變數（都設成 Secret）：LINE_TOKEN、LINE_SECRET、LINE_USER、DATA_TOKEN、DATA_REPO
const APP = 'https://tmps61226.github.io/collection-tracker/';
const QR = ['預購', '今天', '逾期', '尾款', '朋友', '說明'];

export default {
  // 舊版機器人在 Cloudflare 綁過「佇列」和「排程」：留空的處理，讓部署能成功（不做任何事）
  async queue(batch) { try { batch.ackAll(); } catch (e) {} },
  async scheduled() {},
  async fetch(req, env, ctx) {
    if (req.method !== 'POST') return new Response('收藏櫃 LINE 機器人運作中');
    const body = await req.text();
    if (!(await verify(body, req.headers.get('x-line-signature') || '', env.LINE_SECRET || ''))) return new Response('bad signature', { status: 401 });
    let ev = [];
    try { ev = JSON.parse(body).events || []; } catch (e) {}
    ctx.waitUntil(Promise.all(ev.map(e => handle(e, env).catch(err => console.log('錯誤：' + String(err && err.message || err).slice(0, 120))))));
    return new Response('ok');
  }
};

async function verify(body, sig, secret) {
  if (!secret || !sig) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body)));
  let s = ''; for (const b of mac) s += String.fromCharCode(b);
  return btoa(s) === sig;
}

// 名字裡像網址的字（例如 xxx.tw、www.）：點後面塞一個看不見的字元，LINE 就不會自動做網站預覽卡片；收藏櫃自己的網址保留
const noLink = t => t.split(APP).map(x => x.replace(/\.(?=[A-Za-z]{2,})/g, '.\u200b').replace(/(https?):\/\//gi, '$1:/\u200b/')).join(APP);

async function reply(env, token, text) {
  const r = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_TOKEN },
    body: JSON.stringify({ replyToken: token, messages: [{ type: 'text', text: noLink(text).slice(0, 4900),
      quickReply: { items: QR.map(t => ({ type: 'action', action: { type: 'message', label: t, text: t } })) } }] })
  });
  if (!r.ok) console.log('LINE 回覆失敗 HTTP ' + r.status);
}

async function loadData(env) {
  const r = await fetch(`https://api.github.com/repos/${env.DATA_REPO}/contents/data.json`, {
    headers: { Authorization: 'Bearer ' + env.DATA_TOKEN, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'line-bot' }
  });
  if (!r.ok) throw new Error('讀不到雲端資料 HTTP ' + r.status);
  return JSON.parse(await r.text());
}

async function handle(e, env) {
  if (e.type !== 'message' || !e.message || e.message.type !== 'text' || !e.replyToken) return;
  if (!e.source || e.source.userId !== env.LINE_USER) return; // 只回主人
  let d;
  try { d = await loadData(env); } catch (err) { return reply(env, e.replyToken, '⚠️ 讀不到收藏櫃的雲端資料，請確認 Cloudflare 的 DATA_TOKEN、DATA_REPO 有沒有設對，或 GitHub 鑰匙是不是到期了。'); }
  return reply(env, e.replyToken, answer(String(e.message.text || '').trim(), d));
}

// ===== 以下算法和收藏櫃 app 相同 =====
function answer(q, d) {
  const S = d.settings || {}, items = (Array.isArray(d.items) ? d.items : []).filter(o => o && Array.isArray(o.items));
  const RATES = Object.assign({ TWD: 1, JPY: .21, CNY: 4.5, KRW: .023, USD: 31, HKD: 4 }, S.rates || {});
  const sub = o => o.items.reduce((a, i) => a + (+i.qty || 0) * (+i.price || 0), 0);
  const shipX = o => (+o.ship || 0) + (+o.supAmt || 0);
  const total = o => sub(o) + shipX(o);
  const units = o => o.items.reduce((a, i) => a + (+i.qty || 1), 0);
  const feeOf = o => (o.fee === '' || o.fee == null) ? (+S.cardFee || 0) : (+o.fee || 0);
  const effRate = o => { const t = total(o);
    if (+o.twPaid > 0 && t > 0) { let x = +o.twPaid; if (o.feeLater === '1') x += (+o.feeAmt > 0 ? +o.feeAmt : x * feeOf(o) / 100); return x / t; }
    if ((o.cur || 'TWD') === 'TWD') return 1 + (o.pm === 'card' ? feeOf(o) / 100 : 0);
    const r = +o.rate > 0 ? +o.rate : (+RATES[o.cur] || 1); return r * (1 + (o.pm === 'card' ? feeOf(o) / 100 : o.pm === 'ali' ? (+o.fee || 0) / 100 : 0)); };
  const tw = (o, n) => n * effRate(o);
  const bagOn = o => o.items.some(i => i.ap) && o.items.some(i => !i.ap);
  const bagLine = (o, i) => { if (!bagOn(o)) return 0; const q2 = +i.qty || 0, ln = q2 * (+i.price || 0); if (i.ap) return -ln;
    const T = o.items.filter(x => x.ap).reduce((a, x) => a + (+x.qty || 0) * (+x.price || 0), 0), rest = o.items.filter(x => !x.ap), rs = rest.reduce((a, x) => a + (+x.qty || 0) * (+x.price || 0), 0), ru = rest.reduce((a, x) => a + (+x.qty || 1), 0);
    return o.shipBy === 'p' && rs > 0 ? T * ln / rs : (ru > 0 ? T * (q2 || 1) / ru : 0); };
  const txI = (o, i) => { if (o.taxf !== 'done') return 0; if (o.items.some(x => +x.tx > 0)) return Math.max(0, +i.tx || 0); const T = +o.taxT || 0, sb = sub(o); return T > 0 && sb > 0 ? T * ((+i.qty || 0) * (+i.price || 0)) / sb : 0; };
  const rawUnit = (o, i) => Math.max(0, tw(o, +i.price || 0) + tw(o, bagLine(o, i)) / (+i.qty || 1) - tw(o, txI(o, i)) / (+i.qty || 1)) + (o.shipBy === 'p' && sub(o) > 0 ? tw(o, shipX(o)) * (+i.price || 0) / sub(o) : tw(o, shipX(o)) / (units(o) || 1));
  const nkey = x => String(x || '').trim().toLowerCase();
  const AV = new Map(); items.forEach(o => { if (o.status === 'wish') return; o.items.forEach(i => { if (!i.avg || !i.name) return; const k = nkey(i.name), t = AV.get(k) || [0, 0]; t[0] += rawUnit(o, i) * (+i.qty || 1); t[1] += +i.qty || 1; AV.set(k, t); }); });
  const unitCost = (o, i) => { if (i.avg && i.name) { const t = AV.get(nkey(i.name)); if (t) return t[0] / (t[1] || 1); } return rawUnit(o, i); };
  const paidAmt = o => (o.status === 'have' || o.status === 'sold') ? total(o) : o.pay === 'paid' ? total(o) : o.pay === 'deposit' ? Math.min(+o.deposit || 0, total(o)) : 0; // 收到貨就算付清
  const nt = o => Math.round(tw(o, total(o))), owe = o => Math.round(tw(o, total(o) - paidAmt(o)));
  // 朋友
  const ip = (o, it) => (it && it.proxy) || o.proxy || '0';
  const got = (o, it) => o.status === 'have' || o.status === 'sold' || (o.status === 'pre' && !!it.got);
  const fpdOf = (o, it) => it && (it.fpd === '0' || it.fpd === '1' || it.fpd === 'g') ? it.fpd : o.fpd;
  const fpaRaw = it => { const v = it && it.fpa; if (v === undefined || v === null || v === '') return null; const n = +v; return isFinite(n) ? n : null; };
  const fpaOrd = o => { const fp = +o.fpaid || 0; if (!(fp > 0)) return null; const F = o.items.filter(i => ip(o, i) === '1'); if (!F.length || F.some(i => fpaRaw(i) != null)) return null;
    const P = F.filter(i => fpdOf(o, i) !== 'g'); if (!P.length) return null; const w = P.map(i => unitCost(o, i) * (+i.qty || 1)), T = w.reduce((a, b) => a + b, 0), M = new Map(); P.forEach((i, k) => M.set(i, T > 0 ? fp * w[k] / T : fp / P.length)); return M; };
  const fpay = (o, it, n, om) => { const st = fpdOf(o, it); let pa = fpaRaw(it);
    const R = (k, x) => Object.assign({ k, st, nt: n, pa, rec: 0, owe: 0, over: 0 }, x);
    if (st === 'g') return R('gift');
    if (pa == null) { const M = om !== undefined ? om : fpaOrd(o); if (M && M.has(it)) pa = Math.round(M.get(it)); }
    if (pa != null) { if (pa >= n && (pa > 0 || n <= 0)) { if (st === '0') return R('chk', { rec: pa }); return R(pa > n ? 'over' : 'paid', { rec: pa, over: pa - n }); }
      if (pa > 0) return st === '1' ? R('paid', { rec: pa }) : R('part', { rec: pa, owe: n - pa }); return st === '1' ? R('chk') : R('unpaid', { owe: n }); }
    if (n <= 0) return R('paid'); if (st === '1') return R('paid'); if (st === '0') return R('unpaid', { owe: n }); return R('unk'); };
  const fpOk = p => p.k === 'gift' || p.k === 'paid' || p.k === 'over';
  const FL = []; items.forEach(o => { if (o.status === 'wish') return; let om; o.items.forEach(it => { if (ip(o, it) !== '1') return; if (om === undefined) om = fpaOrd(o);
    const n = Math.round(unitCost(o, it) * (+it.qty || 1)), p = fpay(o, it, n, om), g = got(o, it), gv = !!it.giv;
    FL.push({ o, it, n, p, g, gv, q: +it.qty || 1, done: g && gv && fpOk(p), fr: it.fn || ((o.src === '朋友幫買' && o.seller) ? o.seller : '朋友') }); }); });
  const fnorm = x => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

  const NT = v => '$' + Math.round(v).toLocaleString('en-US');
  const day = off => new Date(Date.now() + 8 * 3600e3 + off * 864e5).toISOString().slice(0, 10), T0 = day(0), T1 = day(1);
  const dd = (a, b) => Math.round((new Date(b + 'T00:00Z') - new Date(a + 'T00:00Z')) / 864e5);
  const md = s => s ? +s.slice(5, 7) + '/' + +s.slice(8, 10) : '';
  const sh = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
  // 一行短短的：賣家（最多 5 字）・品名（最多 9 字）
  const nm = o => { const f = o.items.find(i => i.name) || {}; return (o.seller ? sh(o.seller, 5) + '・' : '') + sh(f.name || '商品', 9) + (o.items.length > 1 ? '等' + o.items.length : ''); };
  const cut = (L, n, f) => L.slice(0, n).map(f).join('\n') + (L.length > n ? '\n…還有 ' + (L.length - n) + ' 筆' : '');
  const pre = items.filter(o => o.status === 'pre');
  const k = q.replace(/\s/g, '');

  if (/^(說明|help|\?|？|指令|選單|你好|嗨|hi)$/i.test(k)) return '可以打：\n預購｜今天｜逾期｜尾款｜朋友\n朋友名字（看明細）\n品名或角色，例如「漢頓」\n\n💰＝還沒付清';
  if (/^(預購|到貨|預購清單)$/.test(k)) {
    if (!pre.length) return '目前沒有預購中的訂單 🎉';
    const od = pre.filter(o => o.eta && o.eta < T0).sort((a, b) => a.eta < b.eta ? -1 : 1), up = pre.filter(o => !(o.eta && o.eta < T0)).sort((a, b) => (a.eta || '9999') < (b.eta || '9999') ? -1 : 1);
    const ln = o => (o.eta ? md(o.eta) : '未定') + ' ' + nm(o) + ' ' + NT(nt(o)) + (owe(o) > 0 ? '💰' : '');
    return '📦 預購 ' + pre.length + ' 筆' + (od.length ? '（逾期 ' + od.length + '）' : '') + (od.length ? '\n\n⏰ 逾期\n' + cut(od, 6, ln) : '') + (up.length ? '\n\n接下來\n' + cut(up, 12, ln) : '');
  }
  if (/^(今天|明天|今日|最近)$/.test(k)) {
    const a = pre.filter(o => o.eta === T0), b = pre.filter(o => o.eta === T1), ln = o => nm(o) + ' ' + NT(nt(o)) + (owe(o) > 0 ? '💰' : '');
    if (!a.length && !b.length) return '今天、明天都沒有預計到手的';
    return '📅 今天 ' + a.length + ' 筆' + (a.length ? '\n' + a.map(ln).join('\n') : '') + '\n\n明天 ' + b.length + ' 筆' + (b.length ? '\n' + b.map(ln).join('\n') : '');
  }
  if (/^(逾期|延遲|還沒到)$/.test(k)) {
    const L = pre.filter(o => o.eta && o.eta < T0).sort((a, b) => a.eta < b.eta ? -1 : 1);
    if (!L.length) return '沒有逾期的預購 👍';
    return '⏰ 逾期 ' + L.length + ' 筆\n' + cut(L, 15, o => md(o.eta) + ' ' + nm(o) + '（' + dd(o.eta, T0) + '天）');
  }
  if (/^(尾款|沒付|未付|付款|欠款|待付)$/.test(k)) {
    const L = items.filter(o => o.status !== 'wish' && owe(o) > 0).sort((a, b) => owe(b) - owe(a));
    if (!L.length) return '全部都付清了 👍';
    return '💰 待付 ' + L.length + ' 筆，共 ' + NT(L.reduce((a, o) => a + owe(o), 0)) + '\n' + cut(L, 15, o => nm(o) + ' ' + NT(owe(o)));
  }
  const frSum = A => ({ owe: A.reduce((a, x) => a + (x.p.owe > 0 ? x.p.owe : 0), 0), hand: A.filter(x => x.g && !x.gv).length, pre: A.filter(x => !x.g).length, chk: A.filter(x => x.p.k === 'unk' || x.p.k === 'chk').length });
  const frLine = s => [s.owe > 0 ? '待收' + NT(s.owe) : '', s.hand ? '待交' + s.hand : '', s.pre ? '預購' + s.pre : '', s.chk ? '待確認' + s.chk : ''].filter(Boolean).join('・');
  if (/^(朋友|朋友帳|代買)$/.test(k)) {
    const G = new Map(); FL.filter(x => !x.done).forEach(x => { if (!G.has(x.fr)) G.set(x.fr, []); G.get(x.fr).push(x); });
    if (!G.size) return '朋友的帳都結清、東西也都交了 🎉';
    const L = [...G].map(([f, A]) => [f, frSum(A)]).sort((a, b) => b[1].owe - a[1].owe);
    return '👭 朋友（共待收 ' + NT(L.reduce((a, x) => a + x[1].owe, 0)) + '）\n' + L.map(([f, s]) => sh(f, 8) + '：' + (frLine(s) || '待確認')).join('\n') + '\n\n打名字看明細';
  }
  // 朋友名字
  const kn = fnorm(k);
  if (kn) {
    const fs = [...new Set(FL.map(x => x.fr))], hit = fs.find(f => fnorm(f) === kn) || (kn.length >= 2 ? fs.find(f => fnorm(f).includes(kn)) : null);
    if (hit) {
      const A = FL.filter(x => x.fr === hit && !x.done), s = frSum(A);
      if (!A.length) return hit + ' 都結清、也都交了 🎉';
      const unpaid = A.filter(x => x.p.owe > 0 || x.p.k === 'unk' || x.p.k === 'chk'), paid = A.filter(x => !unpaid.includes(x));
      const ln = x => sh(x.it.name || '商品', 12) + (x.q > 1 ? '×' + x.q : '') + ' ' + NT(x.p.owe > 0 ? x.p.owe : x.n) + (!x.g ? '' : !x.gv ? ' 📦' : '') + (x.p.k === 'gift' ? ' 🎁' : '');
      return '👭 ' + hit + '　' + (frLine(s) || '') + (unpaid.length ? '\n\n💰 還沒付\n' + cut(unpaid, 12, ln) : '') + (paid.length ? '\n\n✅ 已付\n' + cut(paid, 8, ln) : '') + (A.some(x => x.g && !x.gv) ? '\n\n📦＝到貨了還沒交' : '');
    }
  }
  // 搜尋品名／角色／賣家／分類
  if (k.length < 1) return '打「說明」看看我可以查什麼';
  const R = []; items.forEach(o => { if (o.status === 'wish') return; o.items.forEach(it => { if (ip(o, it) === '1') return;
    const hay = [it.name, it.ch, it.cat, o.cat, o.seller, o.src, it.kind, it.note].map(fnorm).join('|'); if (hay.includes(kn)) R.push({ o, it }); }); });
  if (!R.length) return '找不到「' + q + '」，打「說明」看可以查什麼';
  const qty = R.reduce((a, x) => a + (+x.it.qty || 1), 0), cost = R.reduce((a, x) => a + unitCost(x.o, x.it) * (+x.it.qty || 1), 0);
  const c = s => R.filter(x => s(x)).reduce((a, x) => a + (+x.it.qty || 1), 0), cp = c(x => !got(x.o, x.it)), sold = R.reduce((a, x) => a + Math.max(0, Math.min(+x.it.sq || 0, +x.it.qty || 1)), 0);
  const L = R.slice().sort((a, b) => (b.o.buyDate || '') < (a.o.buyDate || '') ? -1 : 1);
  return '🔍 ' + sh(q, 10) + '：' + qty + ' 件・' + NT(cost) + '\n' + ['到手' + (qty - cp - sold), cp ? '預購' + cp : '', sold ? '賣出' + sold : ''].filter(Boolean).join('・') + '\n\n最近\n' + cut(L, 8, x => sh(x.it.name || '商品', 12) + ((+x.it.qty || 1) > 1 ? '×' + x.it.qty : '') + ' ' + NT(unitCost(x.o, x.it) * (+x.it.qty || 1)));
}
