/**
 * 收藏櫃・包裹通知信自動讀取（Google Apps Script）
 *
 * 做什麼：每 15 分鐘看一次 Gmail，只讀「賣貨便」、「蝦皮」和「Track.TW」寄來的通知信，
 *         把包裹的進度（新訂單／已出貨／已到店／已取件）寫到你私人倉庫裡的 pkg-inbox.json。
 *         收藏櫃打開時會自己讀這個檔，更新「我的包裹」。
 * 不會做：不刪信、不寄信、不改信、不讀其他寄件人的信。
 *
 * 設定（只要做一次）：
 *   1. 左邊「專案設定」→ 最下面「指令碼屬性」，新增兩個：
 *        GH_TOKEN ＝ 你新產生的 GitHub 金鑰（只開 collection-data、Contents: Read and write）
 *        GH_REPO  ＝ tmps61226/collection-data
 *   2. 回到編輯器，上面的函式選「setup」，按「執行」，照畫面同意授權。
 *   想看它讀到什麼、但不寫入：函式選「test」按執行，看下面的「執行記錄」。
 */
var CFG = {
  query: 'in:anywhere newer_than:4d {from:no-reply@sp88.com from:info@mail.shopee.tw from:stats.spx@shopee.com from:no-reply@track.tw}',
  file: 'pkg-inbox.json',
  keep: 400
};

function setup() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('GH_TOKEN') || !p.getProperty('GH_REPO')) throw new Error('請先到「專案設定 → 指令碼屬性」新增 GH_TOKEN 和 GH_REPO');
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'run') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('run').timeBased().everyMinutes(15).create();
  var n = run();
  Logger.log('設定完成 ✓ 之後每 15 分鐘自動檢查一次。這次寫入 ' + n + ' 則新的包裹通知。');
}

/** 排程每 15 分鐘跑這個 */
function run() {
  var evs = collect_();
  if (!evs.length) return 0;
  var cur = ghRead_();
  var have = {};
  cur.list.forEach(function (e) { have[e.id] = 1; });
  var add = evs.filter(function (e) { return !have[e.id]; });
  if (!add.length) return 0;
  var list = cur.list.concat(add);
  list.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
  if (list.length > CFG.keep) list = list.slice(list.length - CFG.keep);
  ghWrite_(list, cur.sha, add.length);
  return add.length;
}

/** 只看判讀結果，不寫入任何地方 */
function test() {
  var evs = collect_();
  Logger.log('最近 4 天讀到 ' + evs.length + ' 則包裹通知：');
  evs.forEach(function (e) {
    Logger.log([e.at.slice(0, 16), e.src, e.side || '', e.ev, e.no, e.last || '', e.shop || '', (e.items || []).map(function (i) { return i.n + '×' + i.q; }).join('、'), e.place || '', e.due || '', e.code || '', e.amt || ''].join(' | '));
  });
}

function collect_() {
  var out = [];
  var threads = GmailApp.search(CFG.query, 0, 100);
  threads.forEach(function (th) {
    th.getMessages().forEach(function (m) {
      var from = m.getFrom() || '';
      if (!/sp88\.com|shopee|track\.tw/i.test(from)) return;
      var body = '';
      try { body = m.getBody(); } catch (e) { }
      if (!body) { try { body = m.getPlainBody(); } catch (e) { } }
      var ev = parseMail(from, m.getSubject() || '', norm(body), m.getDate().toISOString(), m.getId());
      if (ev) out.push(ev);
    });
  });
  return out;
}

function ghRead_() {
  var p = PropertiesService.getScriptProperties(), repo = p.getProperty('GH_REPO'), tok = p.getProperty('GH_TOKEN');
  var r = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/contents/' + CFG.file, { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json' }, muteHttpExceptions: true });
  var c = r.getResponseCode();
  if (c === 404) return { list: [], sha: null };
  if (c !== 200) throw new Error('讀取倉庫失敗（' + c + '）：' + (c === 401 ? '金鑰無效或過期' : c === 403 ? '金鑰沒有權限（Contents 要選 Read and write）' : r.getContentText().slice(0, 120)));
  var j = JSON.parse(r.getContentText()), list = [];
  try { list = JSON.parse(Utilities.newBlob(Utilities.base64Decode(String(j.content).replace(/\s/g, ''))).getDataAsString('UTF-8')); } catch (e) { list = []; }
  return { list: Array.isArray(list) ? list : [], sha: j.sha };
}

function ghWrite_(list, sha, n) {
  var p = PropertiesService.getScriptProperties(), repo = p.getProperty('GH_REPO'), tok = p.getProperty('GH_TOKEN');
  var body = { message: '包裹通知 +' + n, content: Utilities.base64Encode(JSON.stringify(list), Utilities.Charset.UTF_8) };
  if (sha) body.sha = sha;
  var r = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/contents/' + CFG.file, { method: 'put', contentType: 'application/json', payload: JSON.stringify(body), headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json' }, muteHttpExceptions: true });
  var c = r.getResponseCode();
  if (c !== 200 && c !== 201) throw new Error('寫入倉庫失敗（' + c + '）：' + r.getContentText().slice(0, 160));
}

/* ===================== 以下是判讀信件的部分（純文字處理） ===================== */

/** 把信的 HTML 變成好判讀的文字：表格的格子用 Tab 分開、一列一行 */
function norm(h) {
  return String(h || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<(br|\/tr|\/p|\/div|\/li|\/h\d|\/table)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/&#x([0-9a-f]+);/gi, function (_, n) { return cp_(parseInt(n, 16)); })
    .replace(/&#(\d+);/g, function (_, n) { return cp_(+n); })
    .replace(/\|/g, '\t')
    .replace(/[ 　\r ]+/g, ' ')
    .replace(/ *\t[ \t]*/g, '\t')
    .replace(/ *\n[ \n\t]*/g, '\n')
    .trim();
}
function cp_(n) { try { return String.fromCodePoint(n); } catch (e) { return ''; } }
function num_(s) { var m = String(s || '').replace(/,/g, '').match(/\d+(\.\d+)?/); return m ? Math.round(+m[0]) : 0; }
function field_(t, label) { var m = t.match(new RegExp(label + '\\s*[：:]\\s*([^\\t\\n]+)')); return m ? m[1].trim() : ''; }
function ymd_(y, m, d) { return y + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2); }
/** [連結文字](網址) → 連結文字 */
function unlink_(s) { return String(s || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim(); }

function parseMail(from, subject, text, dateISO, id) {
  var t = unlink_(text), sub = String(subject || ''), ev = null;
  if (/sp88\.com/i.test(from) || /^賣貨便/.test(sub)) ev = parseMyship_(sub, t);
  else if (/shopee/i.test(from)) ev = parseShopee_(sub, t);
  else if (/track\.tw/i.test(from)) ev = parseTrackTw_(sub, t);
  if (!ev || !ev.no || !ev.ev) return null;
  ev.id = String(id); ev.at = dateISO;
  return ev;
}

function items_(t) {
  var a = t.indexOf('小計'), b = t.indexOf('商品總額');
  if (a < 0 || b < a) return [];
  var seg = t.slice(a + 2, b), out = [], re = /([^\n\t$][^\n\t]*?)[\s\t]*\$\s?([\d,]+)[\s\t]+(\d+)[\s\t]+\$\s?([\d,]+)/g, m;
  while ((m = re.exec(seg))) out.push({ n: m[1].trim().slice(0, 80), p: num_(m[2]), q: +m[3] || 1 });
  return out;
}

function parseMyship_(sub, t) {
  var no = (sub.match(/CM\d{9,}/) || t.match(/CM\d{9,}/) || [])[0];
  if (!no) return null;
  var ev = { src: 'myship', no: no };
  var shop = field_(t, '賣場名稱'), rc = field_(t, '收件者資訊'), tot = num_(field_(t, '訂單總額')), pay = field_(t, '付款方式');
  if (shop) ev.shop = shop.slice(0, 60);
  if (tot) ev.amt = tot;
  if (pay) ev.pay = pay.slice(0, 20);
  if (rc) ev.rc = rc.split(' ')[0].slice(0, 20);
  var ri = t.indexOf('收件者資訊');
  if (ri >= 0) { var s = t.slice(ri, ri + 90).match(/([^\s\t：:]+門市)/); if (s) ev.place = s[1]; }
  var its = items_(t); if (its.length) ev.items = its;
  var m;
  if (/訂單成立通知/.test(sub)) {
    ev.ev = 'new';
    if ((m = t.match(/《(.+?)》有新的訂單成立/))) { ev.side = 'sell'; if (!ev.shop) ev.shop = m[1].slice(0, 60); }
    else { ev.side = 'buy'; if (!ev.shop && (m = t.match(/已經收到您在《(.+?)》的訂單/))) ev.shop = m[1].slice(0, 60); }
    return ev;
  }
  if (/完成寄貨/.test(sub)) {
    ev.ev = 'ship'; ev.side = 'buy';
    if ((m = t.match(/交貨便單號\s*[：:]\s*([A-Z0-9]+)/))) ev.code = m[1];
    if (!ev.shop && (m = t.match(/感謝您在\s*(.+?)\s*購物/))) ev.shop = m[1].slice(0, 60);
    if ((m = t.match(/已於\s*(\d{4})\/(\d{1,2})\/(\d{1,2})\s*安排出貨/))) ev.d = ymd_(m[1], m[2], m[3]);
    return ev;
  }
  if (/已送達/.test(sub)) {
    ev.ev = 'arrive'; ev.side = 'buy';
    if ((m = t.match(/取貨代碼\s*[：:]\s*([A-Z0-9]+)/))) ev.code = m[1];
    if ((m = t.match(/請您於\s*(\d{4}-\d{2}-\d{2})\s*前至\s*7-ELEVEN\s*(\S+?)\s*完成取件/))) { ev.due = m[1]; if (!ev.place) ev.place = m[2] + '門市'; }
    if ((m = t.match(/已在\s*(\d{4}-\d{2}-\d{2})\s*送達/))) ev.d = m[1];
    return ev;
  }
  if (/買家完成取貨/.test(sub)) { ev.ev = 'picked'; ev.side = 'sell'; return ev; }
  if (/買家未於/.test(sub)) { ev.ev = 'unclaimed'; ev.side = 'sell'; return ev; }
  return null;
}

function parseShopee_(sub, t) {
  t = t.replace(/\*/g, '');
  var ev = { src: 'shopee', side: 'buy' }, m;
  if (/代收款繳款證明/.test(sub)) {
    if (!(m = t.match(/蝦皮訂單編號\s*[：:][\s\t]*([0-9A-Z]{10,})/))) return null;
    ev.no = m[1]; ev.ev = 'picked';
    if ((m = t.match(/取件店名\s*[：:][\s\t]*([^\t\n]+)/))) ev.place = m[1].trim().slice(0, 60);
    if ((m = t.match(/包裹配送碼\s*[：:][\s\t]*([0-9A-Z]{8,})/))) ev.code = m[1];
    if ((m = t.match(/取件完成時間\s*[：:][\s\t]*(\d{4}-\d{2}-\d{2})/))) ev.d = m[1];
    return ev;
  }
  if (!(m = sub.match(/#\s*([0-9A-Z]{10,})/))) return null;
  ev.no = m[1];
  if (/已送達|已完成|已取件/.test(sub)) ev.ev = 'picked';
  else if (/已出貨|已寄出|出貨通知/.test(sub)) ev.ev = 'ship';
  else if (/已到店|已抵達|待取件|到貨/.test(sub)) ev.ev = 'arrive';
  else return null;
  if ((m = t.match(/賣家名稱\s*[：:][\s\t]*([^\t\n]+)/))) ev.shop = m[1].trim().slice(0, 60);
  if ((m = t.match(/總金額\s*[：:][\s\t]*NT\$\s*([\d,]+)/))) ev.amt = num_(m[1]);
  var cut = t.indexOf('商品總額'), tt = cut > 0 ? t.slice(0, cut) : t;
  var its = [], re = /(?:^|\n|\t)\d+\.\s*([^\t\n]+)/g, x;
  while ((x = re.exec(tt)) && its.length < 10) {
    var q = tt.slice(x.index, x.index + 400).match(/數量\s*[：:][\s\t]*(\d+)/);
    its.push({ n: x[1].trim().slice(0, 80), q: q ? +q[1] : 1 });
  }
  if (its.length) ev.items = its;
  if ((m = t.match(/已於\s*(\d{2})-(\d{2})-(\d{4})\s*配達/))) ev.d = ymd_(m[3], m[2], m[1]);
  return ev;
}

if (typeof module !== 'undefined') module.exports = { norm: norm, parseMail: parseMail };

/** Track.TW 的「包裹狀態更新」信：用託運單號對到「我的包裹」裡已有的包裹，更新進度和最新貨態（資料來源：Track.TW） */
function parseTrackTw_(sub, t) {
  if (!/包裹狀態更新/.test(sub + t)) return null;
  var h = t.match(/(?:^|\n)([^\n·]{2,30}?)\s*·\s*([A-Za-z0-9-]{6,30})\s*(?:\n|$)/);
  var l = t.match(/最新[\s\]\*]*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s*\n?\s*([^\n]+)/);
  if (!h || !l) return null;
  var carrier = h[1].trim(), txt = l[2].trim().slice(0, 80);
  return { src: 'tracktw', no: h[2].toUpperCase(), carrier: carrier.slice(0, 30), ev: trackSt_(txt, carrier), last: txt, lastAt: l[1] };
}
/** 貨態文字 → 進度。拿不準的一律算「運送中」（進度只會往前，寧可慢一步也不要誤判成已到店／已取件） */
function trackSt_(s, carrier) {
  s = String(s || '');
  if (/退回|未取|逾期|異常|失敗/.test(s)) return 'ship';
  if (/成功取件|完成取件|取件完成|已取件|已取貨|完成取貨|取貨完成|已領取|已簽收|簽收完成|順利送達|配送完成|投遞成功/.test(s) && !/尚未|未完成/.test(s)) return 'picked';
  if (/配達|已到店|到店待取|可取件|待取件/.test(s) && !/即將|前往|物流中心|預計/.test(s)) return /店到店|超商|7-?eleven|7-11|全家|萊爾富|OK/i.test(carrier || '') ? 'arrive' : 'picked';
  if (/尚未|訂單已成立|待寄件|待出貨/.test(s)) return 'new';
  return 'ship';
}
