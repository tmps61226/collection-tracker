// 每天的 LINE 提醒：從私人資料倉庫讀 data.json，用 LINE 官方帳號傳給自己。一天最多一則，裡面依序是：
//   ⏰ 結單：想買的商品「各家價格」裡有填結單日的，今天／明天結單
//   📦 取貨：自己的包裹到店了還沒取，今天是最後一天／明天到期（期限是 App 估的會註明）
//   🤝 面交：今天／明天約好的面交（自己的、幫客人的都算）
//   📦 預購：今天／明天預計到貨的預購
//   ⏰ 逾期：每週一另外列出已經超過預計到貨日、還沒到的預購
// 都沒有就不傳。一天最多傳一次：早上排了好幾個時間跑，傳過了之後當天其他時間就不再傳（GitHub 排程常常晚好幾個小時，這樣比較準時）。
// 需要的 GitHub Secrets：LINE_TOKEN、LINE_USER、DATA_TOKEN（只能讀資料倉庫）、DATA_REPO（例：帳號/倉庫名）。
// 這個倉庫是公開的：記錄（log）裡不印任何訂單內容。
const env = k => (process.env[k] || '').trim();
const [LINE_TOKEN, LINE_USER, DATA_TOKEN, DATA_REPO] = ['LINE_TOKEN', 'LINE_USER', 'DATA_TOKEN', 'DATA_REPO'].map(env);
const APP_URL = 'https://tmps61226.github.io/collection-tracker/';
const DRY = env('DRY_RUN') === '1';

const miss = [['LINE_TOKEN', LINE_TOKEN], ['LINE_USER', LINE_USER], ['DATA_TOKEN', DATA_TOKEN], ['DATA_REPO', DATA_REPO]].filter(x => !x[1]).map(x => x[0]);
if (miss.length && !DRY) { console.log('還沒設定好：' + miss.join('、')); process.exit(1); }

async function loadData() {
  if (env('DATA_FILE')) { const fs = await import('node:fs'); return JSON.parse(fs.readFileSync(env('DATA_FILE'), 'utf8')); }
  const r = await fetch(`https://api.github.com/repos/${DATA_REPO}/contents/data.json`, {
    headers: { Authorization: 'Bearer ' + DATA_TOKEN, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'line-remind' }
  });
  if (!r.ok) { console.log('讀不到雲端資料（HTTP ' + r.status + '），請確認 DATA_TOKEN、DATA_REPO'); process.exit(1); }
  return JSON.parse(await r.text());
}

const d = await loadData();
const S = d.settings || {};
const items = Array.isArray(d.items) ? d.items : [];
const RATES = Object.assign({ TWD: 1, JPY: .21, CNY: 4.5, KRW: .023, USD: 31, HKD: 4 }, S.rates || {});
const sub = o => (o.items || []).reduce((a, i) => a + (+i.qty || 0) * (+i.price || 0), 0);
const total = o => sub(o) + (+o.ship || 0) + (+o.supAmt || 0) - (+o.disc || 0);
const feeOf = o => (o.fee === '' || o.fee == null) ? (+S.cardFee || 0) : (+o.fee || 0);
function effRate(o) { // 和 app 的算法相同
  const t = total(o);
  if (+o.twPaid > 0 && t > 0) { let q = +o.twPaid; if (o.feeLater === '1') q += (+o.feeAmt > 0 ? +o.feeAmt : q * feeOf(o) / 100); return q / t; }
  if ((o.cur || 'TWD') === 'TWD') return 1 + (o.pm === 'card' ? feeOf(o) / 100 : 0);
  const r = +o.rate > 0 ? +o.rate : (+RATES[o.cur] || 1);
  return r * (1 + (o.pm === 'card' ? feeOf(o) / 100 : o.pm === 'ali' ? (+o.fee || 0) / 100 : 0));
}
const nt = o => Math.round(total(o) * effRate(o));
const day = off => new Date(Date.now() + 8 * 3600e3 + off * 864e5).toISOString().slice(0, 10); // 台灣時間
const T0 = day(0), T1 = day(1);
const pre = items.filter(o => o && o.status === 'pre' && /^\d{4}-\d{2}-\d{2}$/.test(o.eta || ''));
const today = pre.filter(o => o.eta === T0), tomorrow = pre.filter(o => o.eta === T1);
// 逾期：預計到貨日已經過了、還在預購中（跟 App 上面「N 筆預購逾期」同一個算法）；只在星期一（台灣時間）提醒
const MON = new Date(Date.now() + 8 * 3600e3).getUTCDay() === 1;
const lateAll = pre.filter(o => o.eta < T0).sort((a, b) => a.eta < b.eta ? -1 : a.eta > b.eta ? 1 : 0), late = MON ? lateAll : [];
const daysLate = o => Math.round((Date.parse(T0) - Date.parse(o.eta)) / 864e5);

const label = o => {
  const f = (o.items || []).find(i => i.name) || {};
  const nm = (f.name || '商品') + ((o.items || []).length > 1 ? ' 等' + o.items.length + '項' : '');
  return (o.seller ? o.seller + '・' : '') + nm;
};
const NT = v => 'NT$' + Math.round(v).toLocaleString('en-US');
const row = text => ({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [
  { type: 'text', text: '•', size: 'sm', color: '#9a8f84', flex: 0 },
  { type: 'text', text, size: 'sm', color: '#3d3530', wrap: true, flex: 1 }] });
const line = o => row(label(o) + '（' + NT(nt(o)) + '）');
const sec = (title, L, f) => L.length ? [
  { type: 'text', text: title, weight: 'bold', size: 'md', color: '#3d3530', wrap: true, margin: 'lg' },
  { type: 'separator', margin: 'md' },
  { type: 'box', layout: 'vertical', spacing: 'sm', margin: 'md', contents: L.slice(0, 12).map(f || line) },
  ...(L.length > 12 ? [{ type: 'text', text: '…還有 ' + (L.length - 12) + ' 筆', size: 'xs', color: '#9a8f84', margin: 'sm' }] : [])
] : [];

// 結單日：想買的商品，每一家各自的結單日（it.qs[].e）；這筆自己的賣家那一家記在 it.qe（被砍單的那一家不算）
const dOK = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const CURS = { TWD: 'NT$', JPY: '¥', CNY: 'CN¥', KRW: '₩', USD: 'US$', HKD: 'HK$' };
const cut = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n) + '…' : t; };
const qp = (c, p) => (+p > 0 ? '（' + (CURS[c] || '') + Math.round(+p).toLocaleString('en-US') + '）' : '');
const ends = [];
for (const o of items) {
  if (!o || o.status !== 'wish') continue;
  for (const it of (o.items || [])) {
    if (!it) continue;
    const oc = o.cur || 'TWD', nm = cut(it.name || '商品', 30);
    if (!o.cut && dOK(it.qe)) ends.push({ e: it.qe, t: nm + (o.seller ? '｜' + cut(o.seller, 30) : '') + qp(oc, it.price) });
    for (const q of (Array.isArray(it.qs) ? it.qs : [])) if (q && dOK(q.e)) ends.push({ e: q.e, t: nm + (q.s ? '｜' + cut(q.s, 30) : '') + qp(CURS[q.c] ? q.c : oc, q.p) });
  }
}
const endT = ends.filter(x => x.e === T0), endM = ends.filter(x => x.e === T1);
// 包裹：還沒取（已取件／已面交的不算）、有期限的
const pkgs = (Array.isArray(S.pkgs) ? S.pkgs : []).filter(p => p && typeof p === 'object' && (+p.st || 0) < 3 && dOK(p.due));
const isF = p => p.carrier === '面交';
const pick = pkgs.filter(p => !isF(p) && (+p.st || 0) === 2 && p.kind !== 'cus'); // 自己的、已經到店
const pickT = pick.filter(p => p.due === T0), pickM = pick.filter(p => p.due === T1);
const meet = pkgs.filter(isF), meetT = meet.filter(p => p.due === T0), meetM = meet.filter(p => p.due === T1);
const pkT = p => row(cut(p.name || '包裹', 36) + (p.place ? '（' + cut(p.place, 30) + '）' : '') + (p.dueE ? '〔期限是預估的，以物流 App 為準〕' : ''));
const fT = p => row((p.kind === 'cus' && !p.fn ? '幫客人｜' : '') + cut(p.name || '面交', 36) + ((p.tm || p.place) ? '（' + [p.tm, cut(p.place, 30)].filter(Boolean).join(' ') + '）' : ''));
const xT = x => row(x.t);
const lateT = o => row(label(o) + '（預計 ' + +o.eta.slice(5, 7) + '/' + +o.eta.slice(8) + '，晚了 ' + daysLate(o) + ' 天）');
const extra = endT.length + endM.length + pickT.length + pickM.length + meetT.length + meetM.length + late.length;

const TEST = env('TEST_SEND') === 'true';
if (!today.length && !tomorrow.length && !extra && !TEST) { console.log('今天沒有要提醒的'); process.exit(0); }

const body = [
  ...sec('⏰ 今天結單 ' + endT.length + ' 件，要買的記得去喊單！', endT, xT),
  ...sec('⏰ 明天結單 ' + endM.length + ' 件', endM, xT),
  ...sec('📦 今天是取貨最後一天，還有 ' + pickT.length + ' 個包裹沒取！', pickT, pkT),
  ...sec('📦 明天取貨到期，還有 ' + pickM.length + ' 個包裹沒取', pickM, pkT),
  ...sec('🤝 今天面交 ' + meetT.length + ' 件', meetT, fT),
  ...sec('🤝 明天面交 ' + meetM.length + ' 件', meetM, fT),
  ...sec('今天有 ' + today.length + ' 筆預購預計到手，記得確認進度！', today),
  ...sec('明天有 ' + tomorrow.length + ' 筆預購預計到手', tomorrow),
  ...sec('⏰ 有 ' + late.length + ' 筆預購超過預計到貨日了（每週一提醒）', late, lateT)
];
if (!body.length) body.push({ type: 'text', text: '✅ 設定成功！今天和明天都沒有預計到手的預購，有的話每天中午會在這裡提醒你。', size: 'sm', color: '#3d3530', wrap: true, margin: 'lg' });
const altPre = !today.length && !tomorrow.length ? '' : (today.length ? '今天 ' + today.length + ' 筆' : '') + (today.length && tomorrow.length ? '、' : '') + (tomorrow.length ? '明天 ' + tomorrow.length + ' 筆' : '') + '預計到手';
const altX = [endT.length ? '今天結單 ' + endT.length + ' 件' : '', endM.length ? '明天結單 ' + endM.length + ' 件' : '', pickT.length ? '今天取貨最後一天 ' + pickT.length + ' 個' : '', pickM.length ? '明天取貨到期 ' + pickM.length + ' 個' : '', meetT.length ? '今天面交 ' + meetT.length + ' 件' : '', meetM.length ? '明天面交 ' + meetM.length + ' 件' : ''].filter(Boolean);
const HEAD = extra ? '🔔 收藏櫃提醒' : '📦 預購提醒';
const msg = {
  type: 'flex',
  altText: extra ? cut(HEAD + '：' + altX.concat(altPre ? [altPre] : [], late.length ? [late.length + ' 筆預購逾期'] : []).join('、'), 380) : !altPre ? '📦 預購提醒：設定成功' : '📦 預購提醒：' + altPre,
  contents: { type: 'bubble',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#ddd2c8', paddingAll: '16px', contents: [{ type: 'text', text: HEAD, weight: 'bold', size: 'lg', color: '#5c4d42' }] },
    body: { type: 'box', layout: 'vertical', paddingTop: '4px', contents: body } }
};

if (DRY) { console.log(JSON.stringify(msg, null, 1)); process.exit(0); }
const r = await fetch('https://api.line.me/v2/bot/message/push', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + LINE_TOKEN },
  body: JSON.stringify({ to: LINE_USER, messages: [msg] })
});
if (!r.ok) { const t = await r.text(); console.log('LINE 傳送失敗（HTTP ' + r.status + '）' + (/quota|limit/i.test(t) ? '：這個月的免費訊息額度用完了' : r.status === 401 ? '：LINE_TOKEN 不對或過期' : r.status === 400 ? '：LINE_USER 不對，或還沒把官方帳號加為好友' : '')); process.exit(1); }
console.log('已傳送提醒');
// 告訴排程：今天傳過了，當天後面的時間就不用再傳
if (env('GITHUB_OUTPUT')) { const fs = await import('node:fs'); fs.appendFileSync(env('GITHUB_OUTPUT'), 'sent=1\n'); }
