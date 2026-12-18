/**
 * 收藏櫃・包裹通知信自動讀取（Google Apps Script）
 *
 * 做什麼：每 15 分鐘看一次 Gmail，只讀「賣貨便」、「蝦皮」和「Track.TW」寄來的通知信，
 *         把包裹的進度（新訂單／已出貨／已到店／已取件）寫到你私人倉庫裡的 pkg-inbox.json。
 *         蝦皮：「您的款項已確認」（剛付款、待出貨）也會讀，不用等到賣家出貨才出現。
 *         收藏櫃打開時會自己讀這個檔，更新「我的包裹」。
 *         另外（有填 TRACK_TOKEN 才會做）：每 2 小時把「我的包裹」裡還沒取件、有物流單號的包裹，
 *         拿去問 Track.TW 現在到哪了，把最新貨態一起寫進 pkg-inbox.json。資料來源：Track.TW（https://track.tw）。
 * 不會做：不刪信、不寄信、不改信、不讀其他寄件人的信；只「讀」收藏櫃的雲端資料，不會改它。
 *         送給 Track.TW 的只有物流單號和物流公司，沒有商品、金額、姓名。
 *
 * 設定（只要做一次）：
 *   1. 左邊「專案設定」→ 最下面「指令碼屬性」，新增兩個：
 *        GH_TOKEN ＝ 你新產生的 GitHub 金鑰（只開 collection-data、Contents: Read and write）
 *        GH_REPO  ＝ tmps61226/collection-data
 *        TRACK_TOKEN ＝ Track.TW 的 API Token（要自動查貨態才需要；沒填就只讀信）
 *   2. 回到編輯器，上面的函式選「setup」，按「執行」，照畫面同意授權。
 *   想看 Track.TW 會追蹤哪些包裹、但什麼都不寫入：函式選「testTrack」按執行。
 *   想看它讀到什麼、但不寫入：函式選「test」按執行，看下面的「執行記錄」。
 */
var CFG = {
  query: 'in:anywhere newer_than:10d {from:no-reply@sp88.com from:info@mail.shopee.tw from:stats.spx@shopee.com from:no-reply@track.tw}',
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
  Logger.log(p.getProperty('TRACK_TOKEN') ? 'Track.TW 自動查貨態：已開啟（每 2 小時查一次還沒取件的包裹）' : 'Track.TW 自動查貨態：沒有開（指令碼屬性裡沒有 TRACK_TOKEN）');
}

/** 排程每 15 分鐘跑這個 */
function run() {
  var tt = trackSafe_();
  var evs = collect_().concat(tt.evs), n = 0;
  if (evs.length) {
    var cur = ghRead_();
    var have = {};
    cur.list.forEach(function (e) { have[e.id] = 1; });
    var add = evs.filter(function (e) { return !have[e.id]; });
    if (add.length) {
      var list = cur.list.concat(add);
      list.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
      if (list.length > CFG.keep) list = list.slice(list.length - CFG.keep);
      ghWrite_(list, cur.sha, add.length);
      n = add.length;
    }
  }
  tt.commit();   /* 通知寫成功了才記下「這個貨態已經送過」，寫失敗下次會重送 */
  return n;
}

/** 只看判讀結果，不寫入任何地方 */
function test() {
  var evs = collect_();
  Logger.log('最近 10 天讀到 ' + evs.length + ' 則包裹通知：');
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
  /* 退款／退貨／取消的信不是包裹進度（不要把「退款已完成」當成已取件） */
  if (/退款|退貨|取消/.test(sub)) return null;
  /* 「您的款項已確認」：剛下單付款、賣家還沒出貨 → 先建一個「待出貨」的包裹。
     這封信的主旨沒有訂單編號，從內文的「訂單編號:」或「訂單#…」找（其他信照舊，一定要主旨有 #編號 才算） */
  var paid = /款項已確認|付款已確認/.test(sub);
  m = sub.match(/#\s*([0-9A-Z]{10,})/) || (paid && (t.match(/訂單編號\s*[：:][\s\t]*#?\s*([0-9A-Z]{10,})/) || t.match(/訂單\s*#\s*([0-9A-Z]{10,})/)));
  if (!m) return null;
  ev.no = m[1];
  if (paid) {
    ev.ev = 'new';
    var pm = t.match(/付款方式\s*[：:][\s\t]*([^\t\n]+)/), od = t.match(/訂單日期\s*[：:][\s\t]*(\d{4})年(\d{1,2})月(\d{1,2})日/), ad = t.match(/寄送地址\s*[：:][\s\t]*([^\t\n]+)/);
    if (pm) ev.pay = pm[1].trim().slice(0, 20);
    if (od) ev.od = ymd_(od[1], od[2], od[3]);
    /* 只記取件的門市名稱（○○店／○○門市）；宅配的住址、收件人、電話都不記 */
    if (ad) { var st = ad[1].trim().match(/^(.{2,30}?(?:店|門市))(?:\s|$)/); if (st && !/[市縣區路街巷號樓]/.test(st[1].replace(/門市$/, ''))) ev.place = st[1].trim(); }
  }
  else if (/已送達|已完成|已取件/.test(sub)) ev.ev = 'picked';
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

if (typeof module !== 'undefined') module.exports = { norm: norm, parseMail: parseMail, trackSt_: function (s, c) { return trackSt_(s, c); } };

/** Track.TW 的「包裹狀態更新」信：用託運單號對到「我的包裹」裡已有的包裹，更新進度和最新貨態（資料來源：Track.TW） */
function parseTrackTw_(sub, t) {
  if (!/包裹狀態更新/.test(sub + t)) return null;
  var h = t.match(/(?:^|\n)([^\n·]{2,30}?)\s*·\s*([A-Za-z0-9-]{6,30})\s*(?:\n|$)/);
  var l = t.match(/最新[\s\]\*]*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s*\n?\s*([^\n]+)/);
  if (!h || !l) return null;
  var carrier = h[1].trim(), txt = l[2].trim().slice(0, 80);
  return { src: 'tracktw', no: h[2].toUpperCase(), carrier: carrier.slice(0, 30), ev: trackSt_(txt, carrier), last: txt, lastAt: l[1] };
}
/** 貨態文字 → 進度。拿不準的一律算「運送中」（進度只會往前，寧可慢一步也不要誤判成已到店／已取件）
    「寄件門市已收件」「已集貨」這類是包裹剛交給物流，不是你取件；超商的「取件」才是買家取走，宅配要「送達／簽收」才算 */
var TT_STORE = /店到店|超商|7-?eleven|7-?11|交貨便|全家|萊爾富|OK|蝦皮/i;
function trackSt_(s, carrier) {
  s = String(s || '');
  var store = TT_STORE.test(carrier || '');
  if (/退回|未取|逾期|異常|失敗/.test(s)) return 'ship';
  if (/寄件|已收件|收件完成|攬收|攬件|集貨/.test(s)) return /待寄件|尚未寄件/.test(s) ? 'new' : 'ship';
  if (/順利送達|配送完成|投遞成功|已簽收|簽收完成/.test(s) && !/尚未|未完成/.test(s)) return 'picked';
  if (/成功取件|完成取件|取件完成|已取件|已取貨|完成取貨|取貨完成|已領取/.test(s) && !/尚未|未完成/.test(s)) return store ? 'picked' : 'ship';
  if (/配達|已送達|已到店|到店待取|可取件|待取件/.test(s) && !/即將|前往|物流中心|預計/.test(s)) return store ? 'arrive' : 'picked';
  if (/尚未|訂單已成立|待寄件|待出貨/.test(s)) return 'new';
  return 'ship';
}

/* ===================== Track.TW 自動查貨態（要有 TRACK_TOKEN 才會跑） =====================
   流程：讀雲端 data.json 裡「我的包裹」→ 還沒取件、有物流單號的 → 第一次先請 Track.TW 判斷物流公司並登記 →
        之後每 2 小時查一次 → 貨態有變才寫一則通知（收藏櫃用包裹 id 對回去）。
   節制：一次最多查 10 個、登記 5 個；半夜 1–6 點不查；被限速（429）就休息 1 小時；取件後不再查並在 Track.TW 那邊封存。 */
var TT = { base: 'https://track.tw/api/v1', every: 2 * 3600e3, retry: 12 * 3600e3, maxPoll: 10, maxNew: 5, maxOpen: 60 };
var TT_KW = { '7-11': /7-?11|7-?eleven|統一超商|交貨便/i, '全家': /全家|family/i, '萊爾富': /萊爾富|hi-?life/i, 'OK': /OK/i, '蝦皮店到店': /蝦皮|shopee|spx/i, '黑貓': /黑貓|t-?cat|統一速達/i, '新竹物流': /新竹|hct/i, '中華郵政': /郵政|郵局|post/i, '順豐': /順豐|sf/i, 'DHL': /dhl/i };
var TT_EV = { pending: 'new', scheduled: 'new', in_transit: 'ship', out_for_delivery: 'ship', customs: 'ship', arrived: 'arrive', picked_up: 'picked', delivered: 'picked' };
var TT_END = { picked_up: 1, delivered: 1, returned: 1, cancel: 1, lost: 1 };

function trackSafe_() {
  try { return trackRun_(false); }
  catch (e) {
    Logger.log('Track.TW 這次沒查成：' + (e && e.message || e));
    if (e && e.code === 429) PropertiesService.getScriptProperties().setProperty('TT_HOLD', String(Date.now() + 3600e3));
    return { evs: [], commit: function () { } };
  }
}

/** 只看 Track.TW 會追蹤哪些包裹、判斷成哪家物流；不登記、不寫入 */
function testTrack() {
  var P = PropertiesService.getScriptProperties();
  if (!P.getProperty('TRACK_TOKEN')) { Logger.log('指令碼屬性裡沒有 TRACK_TOKEN'); return; }
  var car = ttCarriers_(), open = ttOpen_(true);
  Logger.log('Track.TW 連線正常 ✓ 支援 ' + Object.keys(car).length + ' 家物流。「我的包裹」裡還沒取件、有物流單號的有 ' + open.length + ' 個：');
  open.forEach(function (x) {
    var msg = x.n.map(function (num) { var c = ttPick_(x, num, car); return num + ' → ' + (c ? car[c].name : '判斷不出物流公司（不追蹤）'); }).join('；');
    Logger.log('・' + (x.c || '') + '｜' + msg);
  });
}

function tt_(method, path, body) {
  var tok = PropertiesService.getScriptProperties().getProperty('TRACK_TOKEN');
  var o = { method: method, headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' }, muteHttpExceptions: true };
  if (body) { o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
  var r = UrlFetchApp.fetch(TT.base + path, o), c = r.getResponseCode(), e;
  if (c === 429) { e = new Error('Track.TW 限速中（429），休息 1 小時'); e.code = 429; throw e; }
  if (c === 401) { e = new Error('Track.TW 的 Token 無效或過期（401），請到指令碼屬性檢查 TRACK_TOKEN'); e.code = 401; throw e; }
  var j = null; try { j = JSON.parse(r.getContentText()); } catch (x) { }
  return { code: c, json: j };
}

/** 物流公司清單（快取 6 小時）：{ id: { name, req } }，req=1 表示還要額外資料（例如手機末四碼），這種不追蹤 */
function ttCarriers_() {
  var cache = CacheService.getScriptCache(), c = cache.get('ttcar');
  if (c) { try { return JSON.parse(c); } catch (e) { } }
  var r = tt_('get', '/carrier/available'), m = {};
  if (r.code !== 200 || !Array.isArray(r.json)) throw new Error('讀不到 Track.TW 的物流清單（' + r.code + '）');
  r.json.forEach(function (x) { if (x && x.id) m[x.id] = { name: String(x.name || ''), req: x.requirements && x.requirements.length ? 1 : 0 }; });
  try { cache.put('ttcar', JSON.stringify(m), 21600); } catch (e) { }
  return m;
}

/** 這個包裹可以拿去查的單號：取貨代碼／交貨便單號、物流單號。訂單編號（賣貨便 CM…、跟訂單編號一樣的）不是物流單號，不送 */
function ttNums_(p) {
  var out = [];
  [p.code, p.trk].forEach(function (v) {
    v = String(v || '').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{5,50}$/.test(v) || /^CM\d{9,}$/.test(v) || v === String(p.ono || '').toUpperCase()) return;
    if (out.indexOf(v) < 0) out.push(v);
  });
  return out;
}

/** 「我的包裹」裡還沒取件、有物流單號的包裹。data.json 沒變就用上次記下來的清單，不重新下載 */
function ttOpen_(fresh) {
  var P = PropertiesService.getScriptProperties(), repo = P.getProperty('GH_REPO'), tok = P.getProperty('GH_TOKEN');
  var r = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/contents/', { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json' }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('讀不到倉庫的檔案清單（' + r.getResponseCode() + '）');
  var f = JSON.parse(r.getContentText()).filter(function (x) { return x.path === 'data.json'; })[0];
  if (!f) return [];
  var cached = P.getProperty('TT_PK');
  if (!fresh && cached && P.getProperty('TT_SHA') === f.sha) { try { return JSON.parse(cached); } catch (e) { } }
  var d = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/contents/data.json', { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github.raw+json' }, muteHttpExceptions: true });
  if (d.getResponseCode() !== 200) throw new Error('讀不到收藏櫃的雲端資料（' + d.getResponseCode() + '）');
  var data = JSON.parse(d.getContentText('UTF-8')), pk = (data && data.settings && data.settings.pkgs) || [], L = [];
  pk.forEach(function (p) {
    if (!p || !p.id || (+p.st || 0) >= 3) return;
    var n = ttNums_(p);
    if (n.length && L.length < TT.maxOpen) L.push({ id: String(p.id), c: String(p.carrier || ''), n: n });
  });
  if (!fresh) { P.setProperty('TT_PK', JSON.stringify(L)); P.setProperty('TT_SHA', f.sha); }
  return L;
}

/** 這個單號是哪家物流：先請 Track.TW 判斷，再跟包裹上選的物流比對；對不上、又不只一家可能時就不追蹤（寧可不查，也不要查到別人的包裹） */
function ttPick_(x, num, car) {
  var r = tt_('post', '/carrier/detect', { tracking_numbers: [num] });
  var ids = ((r.code === 200 && r.json && r.json.carriers) || []).filter(function (id) { return car[id] && !car[id].req; });
  var kw = TT_KW[x.c], hit = kw ? ids.filter(function (id) { return kw.test(car[id].name); })[0] : null;
  return hit || (ids.length === 1 ? ids[0] : null);
}

function ttImport_(x, car) {
  for (var i = 0; i < x.n.length; i++) {
    var num = x.n[i], cid = ttPick_(x, num, car);
    if (!cid) continue;
    var r = tt_('post', '/package/import', { carrier_id: cid, tracking_number: [num], notify_state: 'inactive' });
    var u = r.code === 200 && r.json && (r.json[num] || r.json[Object.keys(r.json)[0]]);
    if (u && typeof u === 'string') return { u: u, n: num, c: car[cid].name };
  }
  return null;
}

/** 最新一筆貨態 */
function ttLatest_(pkg) {
  var H = (pkg && pkg.package_history) || [], best = null, bt = -1;
  H.forEach(function (h) {
    if (!h || !h.status) return;
    var t = +h.time > 0 ? +h.time : Math.floor((Date.parse(h.created_at) || 0) / 1000);
    if (t >= bt) { bt = t; best = h; }
  });
  if (!best) return null;
  return { txt: String(best.status).replace(/\s+/g, ' ').trim().slice(0, 80), stage: String(best.delivery_stage || ''), ts: bt, at: bt > 0 ? Utilities.formatDate(new Date(bt * 1000), 'Asia/Taipei', 'yyyy-MM-dd HH:mm') : '' };
}

function trackRun_() {
  var P = PropertiesService.getScriptProperties(), none = { evs: [], commit: function () { } };
  if (!P.getProperty('TRACK_TOKEN')) return none;
  var now = Date.now();
  if (now < (+P.getProperty('TT_HOLD') || 0)) return none;
  var hr = +Utilities.formatDate(new Date(), 'Asia/Taipei', 'H'), night = hr >= 1 && hr < 6;
  var open = ttOpen_(false), all = P.getProperties(), st = {}, ids = {}, evs = [], set = {}, del = [], nPoll = 0, nNew = 0, car = null;
  Object.keys(all).forEach(function (k) { if (k.indexOf('tt:') === 0) { try { st[k.slice(3)] = JSON.parse(all[k]); } catch (e) { } } });
  open.forEach(function (x) { ids[x.id] = 1; });
  var arch = function (u) { try { tt_('patch', '/package/state/' + u + '/archive'); } catch (e) { if (e.code) throw e; } };
  /* 已經取件／刪掉的包裹：Track.TW 那邊封存，清掉記錄 */
  Object.keys(st).forEach(function (pid) { if (!ids[pid]) { var s = st[pid]; if (s.u && !s.done) arch(s.u); del.push('tt:' + pid); } });
  open.forEach(function (x) {
    var s = st[x.id], key = x.n.join(',');
    if (s && s.done === 1) s = null;   /* 舊版把「寄件門市已收件」誤判成已取件、停止追蹤了；包裹還沒取件就重新登記、繼續查 */
    if (s && s.x && s.k === key && now - s.t < TT.retry) return;   /* 上次判斷不出物流：單號沒變就 12 小時後再試 */
    if (!s || s.x) {
      if (nNew >= TT.maxNew) return;
      nNew++; car = car || ttCarriers_();
      s = ttImport_(x, car) || { x: 1 }; s.k = key; s.t = s.x ? now : 0;
      set['tt:' + x.id] = s;
      if (s.x) return;
    }
    if (s.done) return;
    if (s.t && (night || now - s.t < TT.every)) return;
    if (nPoll >= TT.maxPoll) return;
    nPoll++;
    var r = tt_('get', '/package/tracking/' + s.u);
    s.t = now; set['tt:' + x.id] = s;
    if (r.code === 403 || r.code === 404 || r.code === 410) { delete set['tt:' + x.id]; del.push('tt:' + x.id); return; }   /* Track.TW 那邊被刪了：下次重新登記 */
    if (r.code !== 200 || !r.json) return;
    var h = ttLatest_(r.json);
    if (!h) return;
    var stage = h.stage, ev = TT_EV[stage] || 'info';
    /* Track.TW 的 picked_up／delivered 不一定是你取件了：賣家寄件時（「寄件門市已收件」）也會是 picked_up。
       要看文字：看得出已經取走／送達才算已取件，看得出到店算到店，其他都算運送中，而且繼續追蹤 */
    if (stage === 'picked_up' || stage === 'delivered') {
      var tv = trackSt_(h.txt, s.c);
      if (tv !== 'picked') { ev = tv === 'arrive' ? 'arrive' : 'ship'; stage = ev === 'arrive' ? 'arrived' : 'in_transit'; }
    }
    var sig = h.ts + '|' + stage + '|' + h.txt;
    if (sig !== s.s) {
      s.s = sig;
      evs.push({ id: 'tt:' + x.id + ':' + h.ts + ':' + stage, at: new Date(now).toISOString(), src: 'tracktw', pid: x.id, no: s.n, carrier: s.c, ev: ev, last: h.txt, lastAt: h.at });
    }
    if (TT_END[stage]) { s.done = 2; arch(s.u); }
  });
  return { evs: evs, commit: function () { del.forEach(function (k) { P.deleteProperty(k); }); Object.keys(set).forEach(function (k) { P.setProperty(k, JSON.stringify(set[k])); }); } };
}
