// 收藏櫃 LINE 查詢機器人（Cloudflare Worker）
// 在官方帳號打關鍵字就回覆（回覆訊息不算 LINE 免費額度）。只回覆主人（LINE_USER），其他人傳訊息機器人不理，你仍可在官方帳號後台手動聊天。
// 群組：把機器人邀進群組後，主人在群組打「到貨通知 朋友名字」，機器人會照收藏櫃 App 裡「傳 LINE → 給機器人」存的那份清單回一張卡片。
//       群組裡只處理這一個關鍵字（其他查詢不會在群組回，免得把自己的資料貼到群組），別人打也不會回。
// Cloudflare 變數（都設成 Secret）：LINE_TOKEN、LINE_SECRET、LINE_USER、DATA_TOKEN、DATA_REPO
const APP = 'https://tmps61226.github.io/collection-tracker/';
const QR = ['預購', '今天', '逾期', '尾款', '每月', '朋友', '說明'];

export default {
  // 舊版機器人在 Cloudflare 綁過「佇列」和「排程」：留空的處理，讓部署能成功（不做任何事）
  async queue(batch) { try { batch.ackAll(); } catch (e) {} },
  async scheduled() {},
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'GET' && (url.pathname === '/v' || url.pathname.startsWith('/i/'))) {
      if (!(await linkOk(env, url))) return new Response('這個連結過期了，請在 LINE 再按一次「查看全部」', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (url.pathname === '/v') return viewPage(env, url);
      return imgProxy(env, decodeURIComponent(url.pathname.slice(3)));
    }
    if (req.method !== 'POST') return new Response('收藏櫃 LINE 機器人運作中', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const body = await req.text();
    if (!(await verify(body, req.headers.get('x-line-signature') || '', env.LINE_SECRET || ''))) return new Response('bad signature', { status: 401 });
    let ev = [];
    try { ev = JSON.parse(body).events || []; } catch (e) {}
    ctx.waitUntil(Promise.all(ev.map(e => handle(e, env, url.origin).catch(err => console.log('錯誤：' + String(err && err.message || err).slice(0, 120))))));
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

// 卡片（Flex）：標題、摘要、分段清單；名字完整顯示會自動換行，不用「…」截斷
const C = { ink: '#3d3530', mu: '#9a8f84', br: '#8b7765', red: '#c4543a', ok: '#3f8a5a', bg: '#ddd2c8' };
function card(c, link) {
  const row = r => ({ type: 'box', layout: 'vertical', margin: 'md', contents: [
    { type: 'box', layout: 'horizontal', spacing: 'md', contents: [
      { type: 'text', text: noLink(r.t), size: 'sm', color: C.ink, wrap: true, flex: 1 },
      ...(r.amt ? [{ type: 'text', text: r.amt, size: 'sm', weight: 'bold', color: r.amtColor || C.ink, align: 'end', flex: 0 }] : [])] },
    ...(r.sub ? [{ type: 'text', text: noLink(r.sub), size: 'xs', color: r.subColor || C.mu, wrap: true, margin: 'xs' }] : [])] });
  const body = [];
  c.sections.forEach((sec, k) => {
    if (!sec.rows.length) return;
    if (sec.label) body.push({ type: 'text', text: sec.label, size: 'xs', weight: 'bold', color: sec.color || C.br, margin: k ? 'xl' : 'none' });
    sec.rows.forEach((r, n) => { if (n) body.push({ type: 'separator', margin: 'md', color: '#eee6dc' }); body.push(row(r)); });
    if (sec.more) body.push({ type: 'text', text: '還有 ' + sec.more + ' 筆，按「查看全部」', size: 'xs', color: C.mu, margin: 'md' });
  });
  if (!body.length) body.push({ type: 'text', text: c.empty || '沒有資料', size: 'sm', color: C.ink, wrap: true });
  return { type: 'flex', altText: noLink(c.title + (c.sub ? '｜' + c.sub : '')).slice(0, 380), contents: { type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: C.bg, paddingAll: '14px', contents: [
      { type: 'text', text: noLink(c.title), weight: 'bold', size: 'md', color: '#5c4d42', wrap: true },
      ...(c.sub ? [{ type: 'text', text: noLink(c.sub), size: 'xs', color: '#6f6157', wrap: true, margin: 'xs' }] : [])] },
    body: { type: 'box', layout: 'vertical', paddingAll: '14px', contents: body },
    ...(link ? { footer: { type: 'box', layout: 'vertical', paddingAll: '10px', contents: [{ type: 'button', style: 'link', height: 'sm', color: C.br, action: { type: 'uri', label: '查看全部', uri: link } }] } } : {}) } };
}
async function reply(env, token, ans, origin, noQR) {
  const msg = typeof ans === 'string' ? { type: 'text', text: noLink(ans).slice(0, 4900) } : card(ans, origin ? await makeLink(env, origin, ans.tab || '') : '');
  if (!noQR) msg.quickReply = { items: QR.map(t => ({ type: 'action', action: { type: 'message', label: t, text: t } })) };
  const r = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_TOKEN },
    body: JSON.stringify({ replyToken: token, messages: [msg] })
  });
  if (!r.ok) console.log('LINE 回覆失敗 HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
}

async function loadData(env) {
  const r = await fetch(`https://api.github.com/repos/${env.DATA_REPO}/contents/data.json`, {
    headers: { Authorization: 'Bearer ' + env.DATA_TOKEN, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'line-bot' }
  });
  if (!r.ok) throw new Error('讀不到雲端資料 HTTP ' + r.status);
  return JSON.parse(await r.text());
}

async function handle(e, env, origin) {
  if (e.type !== 'message' || !e.message || e.message.type !== 'text' || !e.replyToken) return;
  if (!e.source || e.source.userId !== env.LINE_USER) return; // 只回主人
  const inGroup = e.source.type === 'group' || e.source.type === 'room', text = String(e.message.text || '').trim();
  const nm = text.match(/^(?:到貨通知|到貨明細)\s*(.*)$/);
  if (inGroup && !nm) return; // 群組裡只處理「到貨通知」，其他關鍵字不回（不把自己的資料貼到群組）
  let d;
  try { d = await loadData(env); } catch (err) { return reply(env, e.replyToken, '⚠️ 讀不到收藏櫃的雲端資料，請確認 Cloudflare 的 DATA_TOKEN、DATA_REPO 有沒有設對，或 GitHub 鑰匙是不是到期了。', '', inGroup); }
  // 到貨通知：不帶「查看全部」連結、不帶快捷按鈕（群組裡的人都看得到）
  if (nm) {
    // 群組裡一定要寫朋友名字，免得把另一位朋友的清單貼錯群組；一對一沒寫名字就用最近準備的那一份
    if (inGroup && !nm[1].trim()) return reply(env, e.replyToken, '請打「到貨通知 朋友名字」，例如：到貨通知 小美', '', true);
    return reply(env, e.replyToken, notice(nm[1].trim(), d), '', true);
  }
  return reply(env, e.replyToken, answer(text, d), origin);
}

// 到貨通知卡片：內容是收藏櫃 App「朋友 → 傳 LINE → 給機器人」當下存的那份清單（settings.botmsg），金額和 App 上看到的一樣
function notice(name, d) {
  const B = (d.settings && d.settings.botmsg && typeof d.settings.botmsg === 'object') ? d.settings.botmsg : {};
  const fn = x => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), K = Object.keys(B).filter(k => B[k] && Array.isArray(B[k].rows) && B[k].rows.length);
  const how = '請先到收藏櫃 App：朋友 → 點開朋友 → 傳 LINE → 勾選要通知的商品 → 按「給機器人」，等它顯示已同步再來打一次。';
  let f = '';
  if (name) { const n = fn(name); f = K.find(k => fn(k) === n) || K.find(k => n && (fn(k).includes(n) || n.includes(fn(k)))) || ''; if (!f) return '還沒有幫「' + name.slice(0, 20) + '」準備到貨通知。\n' + how; }
  else { if (!K.length) return '還沒有準備任何到貨通知。\n' + how; f = K.slice().sort((a, b) => (B[b].t || 0) - (B[a].t || 0))[0]; }
  const m = B[f], R = m.rows.slice(0, 40), owe = Math.round(+m.owe || 0), n = +m.n || m.rows.length;
  // 分成「已到貨」「還沒到貨」兩段：App 存的品名最後有「（未到貨）」就是還沒到；每件只佔一行，不會被切成兩半。送的寫 Gift
  const NA = /\n?（未到貨）$/;
  const rows = R.map(r => { const t = String(r.t || '').slice(0, 120), na = NA.test(t); return { t: t.replace(NA, ''), amt: (String(r.a || '') === '送你的' ? 'Gift' : String(r.a || '')).slice(0, 40), amtColor: r.c === 'r' ? C.red : C.ok, na }; });
  const got = rows.filter(r => !r.na), wait = rows.filter(r => r.na);
  const sections = [got.length ? { label: '✅ 已到貨 ' + got.length, color: C.ok, rows: got } : null, wait.length ? { label: '🚚 還沒到貨 ' + wait.length, color: C.br, rows: wait } : null].filter(Boolean);
  if (m.rows.length > R.length && sections.length) sections[sections.length - 1].rows.push({ t: '…還有 ' + (m.rows.length - R.length) + ' 筆沒列出來' });
  return { title: f + ' 到貨明細' + (m.d ? '（' + String(m.d).slice(0, 8) + '）' : ''), sub: '共 ' + n + ' 筆・' + (owe > 0 ? '待付款 NT$' + owe.toLocaleString('en-US') : '已全部付清'), sections };
}

// ===== 以下算法和收藏櫃 app 相同 =====
function answer(q, d) {
  const S = d.settings || {}, items = (Array.isArray(d.items) ? d.items : []).filter(o => o && Array.isArray(o.items));
  const RATES = Object.assign({ TWD: 1, JPY: .21, CNY: 4.5, KRW: .023, USD: 31, HKD: 4 }, S.rates || {});
  const sub = o => o.items.reduce((a, i) => a + (+i.qty || 0) * (+i.price || 0), 0);
  const shipX = o => (+o.ship || 0) + (+o.supAmt || 0) - (+o.disc || 0);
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
  const iname = o => { const f = o.items.find(i => i.name) || {}; return (f.name || '商品') + (o.items.length > 1 ? ' 等' + o.items.length + '項' : ''); };
  const sec = (label, L, n, f, color) => ({ label, color, rows: L.slice(0, n).map(f), more: Math.max(0, L.length - n) });
  const pre = items.filter(o => o.status === 'pre');
  const k = q.replace(/\s/g, '');

  if (/^(說明|help|\?|？|指令|選單|你好|嗨|hi)$/i.test(k)) return '點下面的按鈕，或打：\n預購・今天・逾期・尾款・每月・朋友\n朋友名字：看那位朋友的明細\n品名或角色：例如「漢頓」\n到貨通知 朋友名字：照 App「給機器人」存的清單發卡片（群組裡也能用）';
  if (/^(預購|到貨|預購清單)$/.test(k)) {
    if (!pre.length) return '目前沒有預購中的訂單 🎉';
    const od = pre.filter(o => o.eta && o.eta < T0).sort((a, b) => a.eta < b.eta ? -1 : 1), up = pre.filter(o => !(o.eta && o.eta < T0)).sort((a, b) => (a.eta || '9999') < (b.eta || '9999') ? -1 : 1);
    const wo = pre.reduce((a, o) => a + owe(o), 0);
    const r = o => ({ t: iname(o), amt: NT(nt(o)), amtColor: owe(o) > 0 ? C.red : C.ink, sub: [o.eta ? md(o.eta) + (o.eta < T0 ? ' 逾期' + dd(o.eta, T0) + '天' : '') : '日期未定', o.seller].filter(Boolean).join('・') });
    return { tab: 'pre', title: '📦 預購中 ' + pre.length + ' 筆', sub: [od.length ? '逾期 ' + od.length + ' 筆' : '', wo > 0 ? '待付 ' + NT(wo) + '（紅色金額＝還沒付清）' : ''].filter(Boolean).join('・'), sections: [sec('⏰ 逾期', od, 4, r, C.red), sec('接下來', up, 6, r)] };
  }
  if (/^(今天|明天|今日|最近)$/.test(k)) {
    const a = pre.filter(o => o.eta === T0), b = pre.filter(o => o.eta === T1);
    const r = o => ({ t: iname(o), amt: NT(nt(o)), amtColor: owe(o) > 0 ? C.red : C.ink, sub: o.seller || '' });
    return { tab: 'pre', title: '📅 今天 ' + a.length + ' 筆・明天 ' + b.length + ' 筆', sections: [sec('今天', a, 8, r), sec('明天', b, 8, r)], empty: '今天、明天都沒有預計到手的' };
  }
  if (/^(逾期|延遲|還沒到)$/.test(k)) {
    const L = pre.filter(o => o.eta && o.eta < T0).sort((a, b) => a.eta < b.eta ? -1 : 1);
    if (!L.length) return '沒有逾期的預購 👍';
    return { tab: 'od', title: '⏰ 逾期 ' + L.length + ' 筆', sub: '過了預計到貨日還沒收到', sections: [sec('', L, 10, o => ({ t: iname(o), amt: dd(o.eta, T0) + '天', amtColor: C.red, sub: md(o.eta) + (o.seller ? '・' + o.seller : '') }))] };
  }
  if (/^(尾款|沒付|未付|付款|欠款|待付)$/.test(k)) {
    const L = items.filter(o => o.status !== 'wish' && owe(o) > 0).sort((a, b) => owe(b) - owe(a));
    if (!L.length) return '全部都付清了 👍';
    return { tab: 'owe', title: '💰 待付 ' + NT(L.reduce((a, o) => a + owe(o), 0)), sub: L.length + ' 筆預購還沒付清', sections: [sec('', L, 10, o => ({ t: iname(o), amt: NT(owe(o)), amtColor: C.red, sub: [o.seller, o.eta ? md(o.eta) + ' 到貨' : ''].filter(Boolean).join('・') }))] };
  }
  // 每月：預購還沒付的錢照預計到貨月份分（跟每月 1、16 號的 LINE 提醒同一套算法：併入的品項不算、加服務費／關稅、送的是 0）。按按鈕或打「每月」就回，回覆不吃每月免費額度
  if (/^(每月|每月要付|每個月|月份|每月付款|每月尾款)$/.test(k)) {
    const subM = o => o.items.reduce((a, i) => a + (i && !i.mg ? (+i.qty || 0) * (+i.price || 0) : 0), 0);
    const totM = o => ['寶寶', '朋友送我', '寶寶買的'].includes(o.src) ? 0 : subM(o) + (+o.ship || 0) + (+o.supAmt || 0) + (+o.svc || 0) + (+o.duty || 0) - (+o.disc || 0);
    const rateM = o => { const t = totM(o);
      if (+o.twPaid > 0 && t > 0) { let x = +o.twPaid; if (o.feeLater === '1') x += (+o.feeAmt > 0 ? +o.feeAmt : x * feeOf(o) / 100); return x / t; }
      if ((o.cur || 'TWD') === 'TWD') return 1 + (o.pm === 'card' ? feeOf(o) / 100 : 0);
      const r = +o.rate > 0 ? +o.rate : (+RATES[o.cur] || 1); return r * (1 + (o.pm === 'card' ? feeOf(o) / 100 : o.pm === 'ali' ? (+o.fee || 0) / 100 : 0)); };
    const oweM = o => { const t = totM(o), p = o.pay === 'paid' ? t : o.pay === 'deposit' ? Math.min(+o.deposit || 0, t) : 0; return Math.round((t - p) * rateM(o)); };
    const L = pre.filter(o => oweM(o) > 0);
    if (!L.length) return '預購都付清了 👍';
    const G = new Map(); L.forEach(o => { const e = o.eta || '', key = !/^\d{4}-\d{2}-\d{2}$/.test(e) ? '9' : e < T0 ? '0' : e.slice(0, 7); if (!G.has(key)) G.set(key, []); G.get(key).push(o); });
    const mName = key => key === '0' ? '⏰ 逾期還沒到' : key === '9' ? '沒填到貨日' : (key.slice(0, 4) === T0.slice(0, 4) ? '' : key.slice(0, 4) + ' 年 ') + +key.slice(5) + ' 月';
    const sumM = A => A.reduce((a, o) => a + oweM(o), 0);
    return { tab: 'owe', title: '💰 每月要付・共 ' + NT(sumM(L)), sub: L.length + ' 筆預購還沒付清・照預計到貨的月份分', sections: [...G.keys()].sort().map(key => {
      const A = G.get(key).sort((a, b) => (a.eta || '') < (b.eta || '') ? -1 : (a.eta || '') > (b.eta || '') ? 1 : oweM(b) - oweM(a));
      return sec(mName(key) + '　' + A.length + ' 筆・' + NT(sumM(A)), A, 4, o => ({ t: iname(o), amt: NT(oweM(o)), amtColor: C.red, sub: [o.seller, o.eta ? md(o.eta) + ' 到貨' : ''].filter(Boolean).join('・') }), key === '0' ? C.red : undefined); }) };
  }
  const frSum = A => ({ owe: A.reduce((a, x) => a + (x.p.owe > 0 ? x.p.owe : 0), 0), hand: A.filter(x => x.g && !x.gv).length, pre: A.filter(x => !x.g).length, chk: A.filter(x => x.p.k === 'unk' || x.p.k === 'chk').length });
  const frLine = s => [s.hand ? '待交 ' + s.hand : '', s.pre ? '預購中 ' + s.pre : '', s.chk ? '付款待確認 ' + s.chk : ''].filter(Boolean).join('・');
  if (/^(朋友|朋友帳|代買)$/.test(k)) {
    const G = new Map(); FL.filter(x => !x.done).forEach(x => { if (!G.has(x.fr)) G.set(x.fr, []); G.get(x.fr).push(x); });
    if (!G.size) return '朋友的帳都結清、東西也都交了 🎉';
    const L = [...G].map(([f, A]) => [f, frSum(A)]).sort((a, b) => b[1].owe - a[1].owe);
    return { title: '👭 朋友・待收 ' + NT(L.reduce((a, x) => a + x[1].owe, 0)), sub: '打朋友名字可以看明細', sections: [sec('', L, 12, ([f, s]) => ({ t: f, amt: s.owe > 0 ? NT(s.owe) : '已付', amtColor: s.owe > 0 ? C.red : C.ok, sub: frLine(s) }))] };
  }
  // 朋友名字
  const kn = fnorm(k);
  if (kn) {
    const fs = [...new Set(FL.map(x => x.fr))], hit = fs.find(f => fnorm(f) === kn) || (kn.length >= 2 ? fs.find(f => fnorm(f).includes(kn)) : null);
    if (hit) {
      const A = FL.filter(x => x.fr === hit && !x.done), s = frSum(A);
      if (!A.length) return hit + ' 都結清、也都交了 🎉';
      const unpaid = A.filter(x => x.p.owe > 0 || x.p.k === 'unk' || x.p.k === 'chk'), paid = A.filter(x => !unpaid.includes(x));
      const r = x => ({ t: (x.it.name || '商品') + (x.q > 1 ? ' ×' + x.q : ''), amt: NT(x.p.owe > 0 ? x.p.owe : x.n), amtColor: x.p.owe > 0 ? C.red : C.ink, sub: [!x.g ? '預購中' : !x.gv ? '到貨了，還沒交給她' : '已交貨', x.p.k === 'gift' ? '送的' : x.p.k === 'unk' || x.p.k === 'chk' ? '付款待確認' : ''].filter(Boolean).join('・') });
      return { title: '👭 ' + hit + (s.owe > 0 ? '・待收 ' + NT(s.owe) : ''), sub: frLine(s), sections: [sec('💰 還沒付', unpaid, 8, r, C.red), sec('✅ 已付', paid, 6, r, C.ok)] };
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
  return { title: '🔍 ' + q + '・' + qty + ' 件・' + NT(cost), sub: ['到手 ' + (qty - cp - sold), cp ? '預購中 ' + cp : '', sold ? '賣出 ' + sold : ''].filter(Boolean).join('・'), sections: [sec('最近買的', L, 6, x => ({ t: (x.it.name || '商品') + ((+x.it.qty || 1) > 1 ? ' ×' + x.it.qty : ''), amt: NT(unitCost(x.o, x.it) * (+x.it.qty || 1)), sub: [x.o.buyDate ? md(x.o.buyDate) : '', x.o.seller, !got(x.o, x.it) ? '預購中' : ''].filter(Boolean).join('・') }))] };
}


// ===== 只能看的收藏頁（LINE「查看全部」）：連結帶簽章，24 小時後失效 =====
async function hmac(env, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.LINE_SECRET || ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function makeLink(env, origin, tab) {
  const e = Math.floor(Date.now() / 1000) + 86400;
  return origin + '/v?e=' + e + '&s=' + (await hmac(env, 'v' + e)) + (tab ? '&t=' + tab : '');
}
async function linkOk(env, url) {
  const e = +url.searchParams.get('e') || 0, s = url.searchParams.get('s') || '';
  return e * 1000 > Date.now() && s.length === 32 && s === (await hmac(env, 'v' + e));
}
async function imgProxy(env, name) {
  if (!/^[\w.\-]+$/.test(name)) return new Response('bad', { status: 400 });
  const r = await fetch(`https://api.github.com/repos/${env.DATA_REPO}/contents/img/${name}`, {
    headers: { Authorization: 'Bearer ' + env.DATA_TOKEN, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'line-bot' } });
  if (!r.ok) return new Response('', { status: 404 });
  const b = new Uint8Array(await r.arrayBuffer());
  const mime = b[0] === 0x89 ? 'image/png' : b[0] === 0xff ? 'image/jpeg' : b[0] === 0x52 ? 'image/webp' : b[0] === 0x47 ? 'image/gif' : 'image/jpeg';
  return new Response(b, { headers: { 'content-type': mime, 'cache-control': 'private, max-age=86400' } });
}
async function viewPage(env, url) {
  let d; try { d = await loadData(env); } catch (e) { return new Response('讀不到雲端資料', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
  const S = d.settings || {}, items = (Array.isArray(d.items) ? d.items : []).filter(o => o && Array.isArray(o.items));
  const RATES = Object.assign({ TWD: 1, JPY: .21, CNY: 4.5, KRW: .023, USD: 31, HKD: 4 }, S.rates || {});
  const sub = o => o.items.reduce((a, i) => a + (+i.qty || 0) * (+i.price || 0), 0), total = o => sub(o) + (+o.ship || 0) + (+o.supAmt || 0) - (+o.disc || 0);
  const feeOf = o => (o.fee === '' || o.fee == null) ? (+S.cardFee || 0) : (+o.fee || 0);
  const eff = o => { const t = total(o); if (+o.twPaid > 0 && t > 0) { let x = +o.twPaid; if (o.feeLater === '1') x += (+o.feeAmt > 0 ? +o.feeAmt : x * feeOf(o) / 100); return x / t; }
    if ((o.cur || 'TWD') === 'TWD') return 1 + (o.pm === 'card' ? feeOf(o) / 100 : 0); const r = +o.rate > 0 ? +o.rate : (+RATES[o.cur] || 1); return r * (1 + (o.pm === 'card' ? feeOf(o) / 100 : 0)); };
  const paid = o => (o.status === 'have' || o.status === 'sold') ? total(o) : o.pay === 'paid' ? total(o) : o.pay === 'deposit' ? Math.min(+o.deposit || 0, total(o)) : 0;
  const units = o => o.items.reduce((a, i) => a + (+i.qty || 1), 0);
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const im = v => typeof v === 'string' && v.startsWith('@img:') ? v.slice(5) : '';
  const rows = [];
  items.forEach(o => { const r = eff(o), owe = Math.round((total(o) - paid(o)) * r), cov = o.imgs && (o.imgs[o.cover] || o.imgs[0]);
    o.items.forEach(i => { const q = +i.qty || 1, c = Math.round(((+i.price || 0) + (sub(o) > 0 && o.shipBy === 'p' ? ((+o.ship || 0) + (+o.supAmt || 0) - (+o.disc || 0)) * (+i.price || 0) / sub(o) : ((+o.ship || 0) + (+o.supAmt || 0) - (+o.disc || 0)) / (units(o) || 1))) * r * q);
      rows.push({ n: i.name || '商品', q, c, st: o.status === 'pre' && i.got ? 'have' : o.status, eta: o.eta || '', bd: o.buyDate || '', se: o.seller || o.src || '', ch: i.ch || '', fn: (i.proxy || o.proxy) === '1' ? (i.fn || '朋友') : '', owe: o.status === 'pre' && owe > 0 ? 1 : 0, od: o.status === 'pre' && o.eta && o.eta < today ? 1 : 0, img: im(i.img && i.img.s) || im(cov && cov.s) }); }); });
  const q = '?e=' + url.searchParams.get('e') + '&s=' + url.searchParams.get('s'), tab = url.searchParams.get('t') || 'all';
  const json = JSON.stringify(rows).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>收藏櫃（只能看）</title>
<style>body{margin:0;background:#f4efe7;color:#3d3530;font:15px/1.5 -apple-system,"PingFang TC",sans-serif}header{position:sticky;top:0;background:#f4efe7;padding:12px 14px 8px;z-index:2}
h1{font-size:20px;margin:0 0 8px}.tabs{display:flex;gap:6px;overflow-x:auto}.tabs button{flex:none;border:0;border-radius:999px;padding:8px 14px;background:#e6ddd0;color:#3d3530;font:inherit}.tabs button.on{background:#3d3530;color:#fff}
input{width:100%;box-sizing:border-box;margin-top:8px;border:1px solid #e0d6c8;border-radius:12px;padding:9px 12px;font:16px inherit;background:#fff}.n{color:#8b7f74;font-size:13px;margin:6px 0 0}
main{padding:4px 12px 40px;display:grid;gap:8px}.c{display:flex;gap:10px;background:#fff;border-radius:14px;padding:10px;align-items:center}.c img,.c .ph{width:64px;height:64px;border-radius:10px;object-fit:cover;background:#efe7dc;flex:none}
.c b{display:block;font-size:15px}.c small{display:block;color:#8b7f74;font-size:12.5px}.t{display:flex;gap:6px;margin-top:3px;flex-wrap:wrap}.t i{font-style:normal;font-size:12px;border-radius:999px;padding:1px 8px;background:#efe7dc}.t .r{background:#f8dcd4;color:#b0442c}.t .g{background:#d8ecdf;color:#2f6b4a}.t .b{background:#e3e0f4;color:#5a4f94}
.p{margin-left:auto;font-weight:700;white-space:nowrap}.m{margin:10px auto;display:block;border:0;background:#e6ddd0;border-radius:999px;padding:10px 20px;font:inherit}</style></head><body>
<header><h1>收藏櫃（只能看）</h1><div class="tabs" id="tb"></div><input id="q" placeholder="搜尋品名、角色、賣家、朋友"><p class="n" id="n"></p></header><main id="l"></main>
<script type="application/json" id="d">${json}</script><script>{
const D=JSON.parse(document.getElementById('d').textContent),Q=${JSON.stringify(q)},T=[['all','全部'],['pre','預購中'],['od','逾期'],['owe','待付'],['have','已到貨'],['fr','幫朋友買'],['wish','想買']];
const F={all:x=>x.st!=='wish',pre:x=>x.st==='pre',od:x=>x.od,owe:x=>x.owe,have:x=>x.st==='have'||x.st==='sold',fr:x=>x.fn&&x.st!=='wish',wish:x=>x.st==='wish'};
let tab=${JSON.stringify(tab)},lim=60;const L=document.getElementById('l'),tb=document.getElementById('tb'),qi=document.getElementById('q'),nn=document.getElementById('n');
const md=s=>s?(+s.slice(5,7))+'/'+(+s.slice(8,10)):'';const N=v=>'$'+v.toLocaleString('en-US');
function el(t,c,x){const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function draw(){tb.innerHTML='';T.forEach(([k,n])=>{const b=el('button',k===tab?'on':'',n);b.onclick=()=>{tab=k;lim=60;draw()};tb.appendChild(b)});
 const s=qi.value.trim().toLowerCase();let A=D.filter(F[tab]||F.all).filter(x=>!s||(x.n+' '+x.ch+' '+x.se+' '+x.fn).toLowerCase().includes(s));
 A.sort((a,b)=>tab==='pre'||tab==='od'?((a.eta||'9')<(b.eta||'9')?-1:1):(b.bd<a.bd?-1:1));nn.textContent=A.length+' 件';L.innerHTML='';
 A.slice(0,lim).forEach(x=>{const c=el('div','c');if(x.img){const i=el('img');i.loading='lazy';i.src='/i/'+encodeURIComponent(x.img)+Q;c.appendChild(i)}else c.appendChild(el('div','ph'));
  const m=el('div');m.style.minWidth='0';m.appendChild(el('b','',x.n+(x.q>1?' ×'+x.q:'')));m.appendChild(el('small','',[x.st==='pre'&&x.eta?md(x.eta)+' 到貨':'',x.se].filter(Boolean).join('・')));
  const t=el('div','t');const tag=(z,k)=>t.appendChild(el('i',k,z));
  if(x.st==='pre')tag(x.od?'逾期':'預購中',x.od?'r':'b');else if(x.st==='have')tag('已到貨','g');else if(x.st==='sold')tag('已售出','');else if(x.st==='wish')tag('想買','');
  if(x.owe)tag('待付','r');if(x.fn)tag('幫'+x.fn+'買','');if(x.ch)tag(x.ch,'');m.appendChild(t);c.appendChild(m);c.appendChild(el('div','p',N(x.c)));L.appendChild(c)});
 if(A.length>lim){const b=el('button','m','再顯示 60 件');b.onclick=()=>{lim+=60;draw()};L.appendChild(b)}}
qi.oninput=()=>{lim=60;draw()};draw()}</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}
