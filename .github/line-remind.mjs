// 每天的 LINE 預購提醒：從私人資料倉庫讀 data.json，找出今天／明天預計到貨的預購，用 LINE 官方帳號傳給自己。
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
const total = o => sub(o) + (+o.ship || 0) + (+o.supAmt || 0);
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

const label = o => {
  const f = (o.items || []).find(i => i.name) || {};
  const nm = (f.name || '商品') + ((o.items || []).length > 1 ? ' 等' + o.items.length + '項' : '');
  return (o.seller ? o.seller + '・' : '') + nm;
};
const NT = v => 'NT$' + Math.round(v).toLocaleString('en-US');
const line = o => ({ type: 'box', layout: 'baseline', spacing: 'sm', contents: [
  { type: 'text', text: '•', size: 'sm', color: '#9a8f84', flex: 0 },
  { type: 'text', text: label(o) + '（' + NT(nt(o)) + '）', size: 'sm', color: '#3d3530', wrap: true, flex: 1 }] });
const sec = (title, L) => L.length ? [
  { type: 'text', text: title, weight: 'bold', size: 'md', color: '#3d3530', wrap: true, margin: 'lg' },
  { type: 'separator', margin: 'md' },
  { type: 'box', layout: 'vertical', spacing: 'sm', margin: 'md', contents: L.slice(0, 12).map(line) },
  ...(L.length > 12 ? [{ type: 'text', text: '…還有 ' + (L.length - 12) + ' 筆', size: 'xs', color: '#9a8f84', margin: 'sm' }] : [])
] : [];

const TEST = env('TEST_SEND') === 'true';
if (!today.length && !tomorrow.length && !TEST) { console.log('今天沒有要提醒的預購'); process.exit(0); }

const body = [
  ...sec('今天有 ' + today.length + ' 筆預購預計到手，記得確認進度！', today),
  ...sec('明天有 ' + tomorrow.length + ' 筆預購預計到手', tomorrow)
];
if (!body.length) body.push({ type: 'text', text: '✅ 設定成功！今天和明天都沒有預計到手的預購，有的話每天中午會在這裡提醒你。', size: 'sm', color: '#3d3530', wrap: true, margin: 'lg' });
const msg = {
  type: 'flex',
  altText: !today.length && !tomorrow.length ? '📦 預購提醒：設定成功' : '📦 預購提醒：' + (today.length ? '今天 ' + today.length + ' 筆' : '') + (today.length && tomorrow.length ? '、' : '') + (tomorrow.length ? '明天 ' + tomorrow.length + ' 筆' : '') + '預計到手',
  contents: { type: 'bubble',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#ddd2c8', paddingAll: '16px', contents: [{ type: 'text', text: '📦 預購提醒', weight: 'bold', size: 'lg', color: '#5c4d42' }] },
    body: { type: 'box', layout: 'vertical', paddingTop: '4px', contents: body },
    footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#8b7765', action: { type: 'uri', label: '打開收藏櫃', uri: APP_URL } }] } }
};

if (DRY) { console.log(JSON.stringify(msg, null, 1)); process.exit(0); }
const r = await fetch('https://api.line.me/v2/bot/message/push', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + LINE_TOKEN },
  body: JSON.stringify({ to: LINE_USER, messages: [msg] })
});
if (!r.ok) { const t = await r.text(); console.log('LINE 傳送失敗（HTTP ' + r.status + '）' + (/quota|limit/i.test(t) ? '：這個月的免費訊息額度用完了' : r.status === 401 ? '：LINE_TOKEN 不對或過期' : r.status === 400 ? '：LINE_USER 不對，或還沒把官方帳號加為好友' : '')); process.exit(1); }
console.log('已傳送提醒');
