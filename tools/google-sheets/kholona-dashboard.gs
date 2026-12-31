/**
 * Kholona daily money dashboard for Google Sheets.
 *
 * You type each day's ad spend in the "Ad spend" tab. Everything else comes from Kholona's own database
 * (Supabase), so revenue is real payments, not what Meta reports: Meta misses buyers who come back later
 * by typing the URL. The script saves your ad spend to Supabase too (table ad_spend), and refreshes every hour.
 *
 * Set up once (docs/DASHBOARD.md has the same steps with pictures in words):
 *   1. Create a new Google Sheet. Extensions -> Apps Script. Delete what is there, paste this whole file, save.
 *   2. Reload the Sheet. A "Kholona" menu appears. Kholona -> Set up the dashboard (allow access when asked).
 *   3. Paste the access key (REPORT_TOKEN from Vercel) when asked. Done.
 * This file is plain ASCII on purpose (special characters are written as \uXXXX), so it survives any copy and paste.
 * Ad spend fills itself once you connect Meta (Kholona -> Connect Meta Ads...). Without it, type each campaign's spend in "Ad spend".
 * Updating an existing sheet: paste the new file over the old one, save, then Kholona -> Set up the dashboard (your data is kept).
 */

const TZ = 'Asia/Kolkata';
const KEY_PROP = 'KHOLONA_REPORT_KEY', META_TOKEN_PROP = 'KHOLONA_META_TOKEN', META_ACT_PROP = 'KHOLONA_META_ACCOUNT';
const META_API = 'https://graph.facebook.com/v21.0';
const TAB = { settings: 'Settings', spend: 'Ad spend', daily: 'Daily', dash: 'Dashboard', chart: 'Chart data', checkout: 'Checkout', steps: 'Maker steps', products: 'Product data' };
const INK = '#3a1f2b', PINK = '#e0457b', SOFT = '#fdf0f4', LINE = '#f1d6df', GOOD_BG = '#e3f5e9', GOOD = '#1e7b45', BAD_BG = '#fde2e1', BAD = '#b3261e', MEH_BG = '#fff4d6';
/** Your Meta campaigns, each matched to the gift its ads sell (the "Daily" column with that gift's sales). */
/* words: a Meta campaign whose name contains one of these fills that column (first match wins). Editable in Settings rows 14-16. */
const CAMPAIGNS = [
  { name: 'Sorry', sales: 'W', product: 'apology', words: 'sorry, apolog, maaf', color: '#6d5dfc' },
  { name: 'Birthday', sales: 'V', product: 'birthday', words: 'birthday, bday, hbd, hpd, january', color: '#f2a33a' },
  { name: 'I love you', sales: 'X', product: 'iloveyou', words: 'love, ily, valentine, propose', color: PINK },
];
const MONEY = '"\u20b9"#,##0', MONEY2 = '"\u20b9"#,##0.00', X = '0.00"x"', PCT = '0%', INT = '#,##0', DATE = 'ddd d mmm yyyy';

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Kholona')
    .addItem('Refresh now', 'refresh')
    .addItem('Set access key\u2026', 'setKey')
    .addItem('Connect Meta Ads\u2026 (fills ad spend for you)', 'connectMeta')
    .addSeparator()
    .addItem('Set up the dashboard (or repair it)', 'setup')
    .addToUi();
}

function setKey() {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.prompt('Kholona access key', 'Paste REPORT_TOKEN (Vercel \u2192 your project \u2192 Settings \u2192 Environment Variables).', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return false;
  const key = answer.getResponseText().trim();
  if (key.length < 24) { ui.alert('That key looks too short. Copy the whole REPORT_TOKEN value.'); return false; }
  PropertiesService.getScriptProperties().setProperty(KEY_PROP, key);
  return true;
}

/** Saves the Meta ad account and a token with ads_read, checks them, and refreshes. A blank token disconnects. */
function connectMeta() {
  const ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties();
  const a = ui.prompt('Meta ad account', 'Your ad account ID (Ads Manager, the number next to the account name, like 1234567890).', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  const act = a.getResponseText().replace(/\D/g, '');
  if (act.length < 6) { ui.alert('That does not look like an ad account ID. It is a long number.'); return; }
  const t = ui.prompt('Meta access token', 'Paste the system user token with ads_read (docs/DASHBOARD.md has the steps). Leave it blank to disconnect.', ui.ButtonSet.OK_CANCEL);
  if (t.getSelectedButton() !== ui.Button.OK) return;
  const token = t.getResponseText().trim();
  if (!token) { props.deleteProperty(META_TOKEN_PROP); props.deleteProperty(META_ACT_PROP); ui.alert('Meta disconnected. Type ad spend in \u2018Ad spend\u2019 again.'); return; }
  const test = fetchMeta_(act, token, addDays_(todayYmd_(), -1), todayYmd_());
  if (test.error) { ui.alert(test.error); return; }
  props.setProperty(META_TOKEN_PROP, token); props.setProperty(META_ACT_PROP, act);
  ui.alert('Connected. Ad spend now fills itself every hour (the last 14 days, per campaign).');
  refresh();
}

/** The words for each campaign column: Settings rows 14-16, or the defaults. */
function matchers_() {
  const st = SpreadsheetApp.getActive().getSheetByName(TAB.settings);
  const typed = st ? st.getRange(14, 2, CAMPAIGNS.length, 1).getValues().map((r) => String(r[0]).trim()) : [];
  return CAMPAIGNS.map((c, i) => (typed[i] || c.words).toLowerCase().split(',').map((w) => w.trim()).filter(Boolean));
}

/** Spend and purchases per day from Meta, split by campaign: { days: { 'yyyy-MM-dd': { total, meta, parts } }, unmatched } or { error }. */
function fetchMeta_(act, token, since, until) {
  const q = { level: 'campaign', fields: 'campaign_name,spend,actions', time_increment: 1, limit: 500, time_range: JSON.stringify({ since: since, until: until }) };
  let url = META_API + '/act_' + act + '/insights?' + Object.keys(q).map((k) => k + '=' + encodeURIComponent(q[k])).join('&');
  const days = {}, unmatched = {}, words = matchers_();
  const bought = (acts) => {
    for (const type of ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase']) {
      const hit = (acts || []).find((x) => x.action_type === type);
      if (hit) return Number(hit.value) || 0;
    }
    return 0;
  };
  for (let page = 0; url && page < 20; page++) {
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    let body = {};
    try { body = JSON.parse(res.getContentText()); } catch (e) { /* not JSON */ }
    if (res.getResponseCode() !== 200) {
      const er = body.error || {}, msg = er.message || ('HTTP ' + res.getResponseCode()), code = Number(er.code) || 0;
      const fix = /api access blocked/i.test(msg) ? 'Meta has blocked the Meta app behind this token: open developers.facebook.com, your app, and clear its alert (or make a new app), then Kholona > Connect Meta Ads... with a new token.'
        : code === 190 ? 'The token expired or was revoked: make a new system user token (ads_read, never expires) and paste it in Kholona > Connect Meta Ads...'
        : code === 100 || code === 803 ? 'The ad account ID looks wrong: use the number after act_ in Ads Manager.'
        : [4, 17, 32, 613, 80000].indexOf(code) >= 0 ? 'Meta rate limit: it fills in again on the next hourly refresh.'
        : 'Check the token (ads_read) and the ad account ID.';
      return { error: 'Meta refused (' + (code || res.getResponseCode()) + (er.error_subcode ? '/' + er.error_subcode : '') + '): ' + msg.slice(0, 120) + ' ' + fix };
    }
    (body.data || []).forEach((r) => {
      const d = days[r.date_start] || (days[r.date_start] = { total: 0, meta: 0, parts: CAMPAIGNS.map(() => 0) });
      const spend = Number(r.spend) || 0, name = String(r.campaign_name || '').toLowerCase(), i = words.findIndex((ws) => ws.some((w) => name.includes(w)));
      d.total += spend; d.meta += bought(r.actions);
      if (i >= 0) d.parts[i] += spend; else if (spend > 0) unmatched[r.campaign_name] = true;
    });
    url = (body.paging && body.paging.next) || '';
  }
  return { days: days, unmatched: Object.keys(unmatched) };
}

/** Fills the last 14 days of "Ad spend" from Meta (total, Meta purchases, and each campaign). Returns a note for the status line. */
function syncMeta_(sheet) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty(META_TOKEN_PROP), act = props.getProperty(META_ACT_PROP);
  if (!token || !act || sheet.getLastRow() < 2) return '';
  const today = todayYmd_(), since = addDays_(today, -13);
  const got = fetchMeta_(act, token, since, today);
  if (got.error) return ' \u00b7 ' + got.error;
  const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, 7), vals = range.getValues();
  let n = 0;
  vals.forEach((r) => {
    const d = ymdOf_(r[0]);
    if (!d || d < since || d > today) return;
    const g = got.days[d] || { total: 0, meta: 0, parts: CAMPAIGNS.map(() => 0) };
    r[1] = Math.round(g.total * 100) / 100; r[2] = g.meta;
    g.parts.forEach((v, i) => { r[4 + i] = v ? Math.round(v * 100) / 100 : ''; });
    n++;
  });
  range.setValues(vals);
  return ' \u00b7 Meta: ' + n + ' days of spend filled' + (got.unmatched.length ? ' (in the total only; add a word from its name in Settings rows 14\u201316: ' + got.unmatched.join(', ').slice(0, 120) + ')' : '');
}

/** Builds (or repairs) every tab, the charts and the hourly refresh. Your typed ad spend and settings are kept. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  ss.setSpreadsheetLocale('en_IN');
  buildSettings_(ss);
  buildSpend_(ss);
  if (!ss.getSheetByName(TAB.products)) writeProducts_(ss, []);
  buildDaily_(ss);
  buildChartData_(ss);
  buildDashboard_(ss);
  tab_(ss, TAB.checkout, 3);
  tab_(ss, TAB.steps, 4);
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'refresh').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('refresh').timeBased().everyHours(1).create();
  ss.setActiveSheet(ss.getSheetByName(TAB.dash));
  let hasKey = !!PropertiesService.getScriptProperties().getProperty(KEY_PROP);
  if (!hasKey) { try { hasKey = setKey(); } catch (e) { /* no dialog when run from the script editor */ } }
  if (hasKey) refresh();
  else status_(ss, 'Almost there: Kholona \u2192 Set access key\u2026, then Kholona \u2192 Refresh now.');
}

/* --------------------------------------------------------------- refresh */

/** Saves the typed ad spend to Supabase, then reloads the daily numbers. Runs every hour, and from the menu. */
function refresh() {
  const ss = SpreadsheetApp.getActive();
  if (!ss.getSheetByName(TAB.dash) || !ss.getSheetByName(TAB.daily)) { status_(ss, 'Run Kholona \u2192 Set up the dashboard first.'); return; }
  const key = PropertiesService.getScriptProperties().getProperty(KEY_PROP);
  if (!key) { status_(ss, 'Add the access key: Kholona \u2192 Set access key\u2026'); return; }
  const settings = ss.getSheetByName(TAB.settings);
  const base = String(settings.getRange('B3').getValue() || 'https://kholona.in').trim().replace(/\/+$/, '');
  const days = Math.max(7, Math.min(400, Math.floor(Number(settings.getRange('B7').getValue()) || 120)));
  const spendTab = ss.getSheetByName(TAB.spend);
  addMissingDates_(spendTab);
  const metaNote = syncMeta_(spendTab);

  const pushed = pushSpend_(spendTab, base, key);
  if (pushed.error) { status_(ss, pushed.error); return; }

  const res = UrlFetchApp.fetch(base + '/api/admin/daily?days=' + days, { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) { status_(ss, explain_(res)); return; }
  const report = JSON.parse(res.getContentText()), rows = report.rows || [];
  writeProducts_(ss, report.products || []);
  writeDaily_(ss.getSheetByName(TAB.daily), rows);
  const extra = refreshCheckout_(ss, base, key);
  settings.getRange('B10').setValue(new Date());
  status_(ss, 'OK \u00b7 ' + rows.length + ' days loaded \u00b7 ad spend saved for ' + pushed.saved + ' day(s)' + (pushed.skipped ? ' \u00b7 ' + pushed.skipped + ' cell(s) in Ad spend are not numbers, so they were skipped' : '') + (pushed.badDates ? ' \u00b7 ' + pushed.badDates + ' date(s) in Ad spend column A are not dates' : '') + extra + metaNote + (report.productsInstalled === false ? ' \u00b7 run migration 0014 to see every product' : ''));
}

function explain_(res) {
  const code = res.getResponseCode();
  let msg = '';
  try { msg = JSON.parse(res.getContentText()).error || ''; } catch (e) { msg = res.getContentText().slice(0, 120); }
  if (code === 401) return 'The access key was refused. Kholona \u2192 Set access key\u2026 and paste REPORT_TOKEN again.';
  if (code === 503) return 'The website says: ' + msg + ' (run the Supabase migration, see docs/DASHBOARD.md).';
  return 'Could not reach the website (' + code + '): ' + msg;
}

/** Sends every row of "Ad spend" to Supabase. A blank spend cell clears that day there too: the sheet is the source of truth. */
function pushSpend_(sheet, base, key) {
  const last = sheet.getLastRow();
  if (last < 2) return { saved: 0, skipped: 0 };
  const values = sheet.getRange(2, 1, last - 1, 7).getValues();
  const spend = [];
  let skipped = 0;
  let badDates = 0;
  values.forEach((r) => {
    const date = ymdOf_(r[0]);
    if (!date) { if (r[0] !== '' || r[1] !== '') badDates++; return; }
    const parts = [r[4], r[5], r[6]].map(toNumber_);
    let amount = toNumber_(r[1]);
    if (amount === undefined || parts.some((x) => x === undefined)) { skipped++; return; }
    const typed = parts.filter((x) => x !== null);
    if (amount === null && typed.length) amount = Math.round(typed.reduce((a, b) => a + b, 0) * 100) / 100;
    const meta = toNumber_(r[2]);
    spend.push({ date: date, spend: amount, metaPurchases: meta === undefined ? null : Math.round(meta), note: String(r[3] || '').slice(0, 200) });
  });
  let saved = 0;
  for (let i = 0; i < spend.length; i += 400) {
    const res = UrlFetchApp.fetch(base + '/api/admin/daily', {
      method: 'post', contentType: 'application/json', payload: JSON.stringify({ spend: spend.slice(i, i + 400) }),
      headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) return { error: 'Saving ad spend failed. ' + explain_(res) };
    saved += JSON.parse(res.getContentText()).saved || 0;
  }
  return { saved: saved, skipped: skipped, badDates: badDates };
}

/** "yyyy-MM-dd" for a date cell, whether Sheets holds it as a date or as text; '' when it is not a date. */
function ymdOf_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  const text = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parsed = text ? new Date(text) : null;
  return parsed && !isNaN(parsed.getTime()) ? Utilities.formatDate(parsed, TZ, 'yyyy-MM-dd') : '';
}

/** A number, null for a blank cell, or undefined for something that is not a number ("Rs 1,200" counts as 1200). */
function toNumber_(v) {
  if (v === '' || v === null) return null;
  if (typeof v === 'number') return v >= 0 ? v : undefined;
  const n = Number(String(v).replace(/[\u20b9,\s]/g, ''));
  return isFinite(n) && n >= 0 ? n : undefined;
}

const dateOf_ = (ymd) => Utilities.parseDate(ymd, TZ, 'yyyy-MM-dd');
const todayYmd_ = () => Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
const addDays_ = (ymd, n) => Utilities.formatDate(new Date(dateOf_(ymd).getTime() + n * 864e5 + 12 * 36e5), TZ, 'yyyy-MM-dd');

/** Keeps a row for every day up to today at the top of "Ad spend", newest first. */
function addMissingDates_(sheet) {
  const today = todayYmd_();
  const first = sheet.getLastRow() >= 2 ? sheet.getRange(2, 1).getValue() : '';
  let newest = ymdOf_(first) || addDays_(today, -61);
  const missing = [];
  while (newest < today) { newest = addDays_(newest, 1); missing.unshift([dateOf_(newest)]); }
  if (!missing.length) return;
  sheet.insertRowsBefore(2, missing.length);
  sheet.getRange(2, 1, missing.length, 1).setValues(missing).setNumberFormat(DATE);
  sheet.getRange(2, 2, missing.length, 1).setNumberFormat(MONEY2);
  sheet.getRange(2, 3, missing.length, 1).setNumberFormat(INT);
  sheet.getRange(2, 5, missing.length, 3).setNumberFormat(MONEY2);
}

/** Writes the numbers from Supabase into "Daily"; the money columns are formulas, so typed spend shows at once. */
function writeDaily_(sheet, rows) {
  const last = sheet.getLastRow();
  if (last >= 2) sheet.getRange(2, 1, last - 1, DAILY_HEADERS.length).clearContent();
  if (!rows.length) return;
  const out = rows.map((r, i) => {
    const n = i + 2;
    const look = (col) => `=IFNA(IF(VLOOKUP(A${n},'${TAB.spend}'!$A:$C,${col},FALSE)="","",VLOOKUP(A${n},'${TAB.spend}'!$A:$C,${col},FALSE)),"")`;
    const sp = `'${TAB.spend}'`, part = (c) => `SUMIFS(${sp}!$${c}:$${c},${sp}!$A:$A,A${n})`, has = (c) => `COUNTIFS(${sp}!$A:$A,A${n},${sp}!$${c}:$${c},"<>")`;
    const spend = `=IF(${look(2).slice(1)}<>"",${look(2).slice(1)},IF(${has('E')}+${has('F')}+${has('G')}=0,"",${part('E')}+${part('F')}+${part('G')}))`;
    return [
      dateOf_(r.day), spend, `=IF(B${n}="","",B${n}*(1+GST))`, r.sales, r.revenue, `=E${n}*(1-IF(A${n}>=INT(FEE_FROM),FEE,0))`, `=F${n}-N(C${n})`,
      `=IF(N(C${n})>0,F${n}/C${n},"")`, `=IF(AND(N(C${n})>0,D${n}>0),C${n}/D${n},"")`, look(3), `=IF(AND(J${n}<>"",D${n}>0),J${n}/D${n},"")`,
      r.ad_sales, `=D${n}-L${n}`, r.visitors, r.ad_visitors, r.makers, r.gifts_made, r.unlock_views, r.pay_clicks, r.checkouts,
      `=IF(N${n}>0,D${n}/N${n},"")`, r.birthday_sales, r.sorry_sales, `=IF(COUNTA('${TAB.products}'!A:A)>1,SUMIFS('${TAB.products}'!D:D,'${TAB.products}'!A:A,A${n},'${TAB.products}'!B:B,"iloveyou"),D${n}-V${n}-W${n})`, r.creator_sales, r.free_unlocks,
      ...['E', 'F', 'G'].map((c) => `=${part(c)}*(1+GST)`),
      ...CAMPAIGNS.map((c) => `=IF(D${n}>0,${c.sales}${n}*F${n}/D${n},0)`),
      ...['AA', 'AB', 'AC'].map((c, i) => `=${['AD', 'AE', 'AF'][i]}${n}-${c}${n}`),
      `=N(C${n})`,
    ];
  });
  sheet.getRange(2, 1, out.length, DAILY_HEADERS.length).setValues(out);
}

function status_(ss, text) {
  const s = ss.getSheetByName(TAB.settings);
  if (s) s.getRange('B11').setValue(text);
}

/* ------------------------------------------------------------- the tabs */

function tab_(ss, name, index) {
  return ss.getSheetByName(name) || ss.insertSheet(name, Math.min(index, ss.getSheets().length));
}

function header_(range) {
  range.setFontWeight('bold').setBackground(INK).setFontColor('#ffffff').setVerticalAlignment('middle').setWrap(true);
}

function buildSettings_(ss) {
  const s = tab_(ss, TAB.settings, 4);
  s.getRange('A1').setValue('Kholona dashboard \u00b7 settings').setFontSize(14).setFontWeight('bold').setFontColor(INK);
  const rows = [
    ['Website', 'https://kholona.in', 'Where Kholona runs.'],
    ['GST Meta adds to ad spend', 0.18, 'Meta bills 18% GST on top of what Ads Manager shows. Set 0% if you claim it back.'],
    ['Razorpay fee (incl. GST)', 0.0236, '2% + 18% GST on the fee. Change it if your plan differs.'],
    ['Price', 199, 'Used for break-even before there are sales.'],
    ['Days to load', 120, 'At most 400.'],
    ['Razorpay fee starts on', dateOf_('2026-12-27'), 'Sales before this date had no Razorpay fee, so the fee is taken off only from this date on.'],
  ];
  rows.forEach((r, i) => {
    const row = 3 + i;
    s.getRange(row, 1).setValue(r[0]).setFontWeight('bold');
    if (s.getRange(row, 2).getValue() === '') s.getRange(row, 2).setValue(r[1]);
    s.getRange(row, 3).setValue(r[2]).setFontColor('#8a6b78');
  });
  s.getRange('B4:B5').setNumberFormat('0.00%');
  s.getRange('B6').setNumberFormat(MONEY);
  s.getRange('B8').setNumberFormat('d mmm yyyy');
  // the fee started on 27 Dec 2026 (an earlier version of this script said 28 Dec), and it is not 0
  if (ymdOf_(s.getRange('B8').getValue()) === '2026-12-28') s.getRange('B8').setValue(dateOf_('2026-12-27'));
  if (s.getRange('B5').getValue() === 0) s.getRange('B5').setValue(0.0236);
  s.getRange('A10').setValue('Last refreshed').setFontWeight('bold');
  s.getRange('B10').setNumberFormat('d mmm yyyy, h:mm am/pm');
  s.getRange('A11').setValue('Status').setFontWeight('bold');
  s.getRange('A13').setValue('Meta campaign names').setFontWeight('bold').setFontColor(PINK);
  s.getRange('C13').setValue('A Meta campaign fills a column when its name contains one of these words (any case, comma-separated; the top row wins). Refresh after a change.').setFontColor('#8a6b78');
  CAMPAIGNS.forEach((c, i) => {
    s.getRange(14 + i, 1).setValue(c.name + ' campaign names contain').setFontWeight('bold');
    if (s.getRange(14 + i, 2).getValue() === '') s.getRange(14 + i, 2).setValue(c.words);
  });
  s.getRange(14, 2, CAMPAIGNS.length, 1).setBackground(SOFT);
  s.setColumnWidth(1, 230); s.setColumnWidth(2, 260); s.setColumnWidth(3, 520);
  ss.setNamedRange('GST', s.getRange('B4'));
  ss.setNamedRange('FEE', s.getRange('B5'));
  ss.setNamedRange('PRICE', s.getRange('B6'));
  ss.setNamedRange('FEE_FROM', s.getRange('B8'));
}

function buildSpend_(ss) {
  const s = tab_(ss, TAB.spend, 1);
  s.getRange('A1:G1').setValues([['Date', 'Ad spend \u20b9 total (leave blank if you fill E\u2013G)', 'Meta purchases (optional)', 'Note (optional)'].concat(CAMPAIGNS.map((c) => c.name + ' \u20b9'))]);
  header_(s.getRange('A1:G1'));
  s.setFrozenRows(1);
  s.setColumnWidth(1, 150); s.setColumnWidth(2, 250); s.setColumnWidth(3, 190); s.setColumnWidth(4, 320);
  [5, 6, 7].forEach((c) => s.setColumnWidth(c, 170));
  s.getRange('B1').setNote('Older days: the total of all campaigns. From now on, leave this blank and type each campaign in E\u2013G: the total is worked out for you. If B has a number, it wins.');
  s.getRange('E1').setNote('Each morning, type yesterday\u2019s "Amount spent" for each campaign from Ads Manager (before GST). Leave a campaign blank if it did not run.');
  s.getRange('C1').setNote('Purchases (or "Website purchases") Ads Manager shows for that day. The dashboard compares it with real sales to show how much Meta misses.');
  ['B2:B', 'E2:G'].forEach((a) => s.getRange(a).setDataValidation(SpreadsheetApp.newDataValidation().requireNumberGreaterThanOrEqualTo(0).setAllowInvalid(false).setHelpText('A number, like 812.40').build()));
  s.getRange('C2:C').setDataValidation(SpreadsheetApp.newDataValidation().requireNumberGreaterThanOrEqualTo(0).setAllowInvalid(false).setHelpText('A whole number').build());
  s.getRange('A2:A').setNumberFormat(DATE);
  s.getRange('B2:B').setNumberFormat(MONEY2);
  s.getRange('E2:G').setNumberFormat(MONEY2);
  s.getRange('B2:C').setBackground(SOFT);
  s.getRange('E2:G').setBackground(SOFT);
  addMissingDates_(s);
}

const DAILY_HEADERS = [
  ['Date', ''], ['Ad spend (Ads Manager)', 'Typed in "Ad spend"'], ['Ad spend incl. GST', 'What the ads really cost'],
  ['Sales', 'Real paid orders (Razorpay), by India date'], ['Revenue', 'What buyers paid'], ['Revenue after fees', 'After the Razorpay fee (only from the start date in Settings)'],
  ['Profit', 'Revenue after fees minus ad spend incl. GST'], ['Real ROAS', 'Revenue after fees \u00f7 ad spend incl. GST. Above 1.0x = profit'],
  ['Cost per sale', 'Ad spend incl. GST \u00f7 sales'], ['Meta purchases', 'Typed in "Ad spend" (optional)'], ['Meta saw', 'Meta purchases \u00f7 real sales'],
  ['Sales from ad clicks', 'Buyer arrived from a Meta ad click'], ['Organic sales', 'No Meta ad click: WhatsApp, Instagram profile, a friend, typed the link, creators'],
  ['Visitors', 'People on the site (not gift links)'], ['Visitors from ads', ''], ['Started making', 'Opened the gift maker'], ['Gifts made', ''],
  ['Saw the price', 'Reached the unlock page'], ['Tapped pay', ''], ['Checkouts', 'Payment windows opened'], ['Visitor \u2192 sale', 'Sales \u00f7 visitors'],
  ['Birthday sales', ''], ['Sorry sales', ''], ['I love you sales', 'From the product report (migration 0014). Until it is run: every gift that is not Birthday or Sorry'], ['Creator-code sales', ''], ['Free-code unlocks', 'Not revenue'],
  ...CAMPAIGNS.map((c) => [c.name + ' ad spend incl. GST', 'From "Ad spend" (Meta, or typed)']),
  ...CAMPAIGNS.map((c) => [c.name + ' revenue after fees', 'Its gift\u2019s sales \u00d7 that day\u2019s revenue after fees per sale']),
  ...CAMPAIGNS.map((c) => [c.name + ' profit', 'Revenue after fees minus its ad spend incl. GST']),
  ['Ad spend incl. GST (0 if none)', 'For the statistics on the Dashboard'],
];

function buildDaily_(ss) {
  const s = tab_(ss, TAB.daily, 2);
  s.getRange(1, 1, 1, DAILY_HEADERS.length).setValues([DAILY_HEADERS.map((h) => h[0])]);
  DAILY_HEADERS.forEach((h, i) => { if (h[1]) s.getRange(1, i + 1).setNote(h[1]); });
  header_(s.getRange(1, 1, 1, DAILY_HEADERS.length));
  s.setRowHeight(1, 42);
  s.setFrozenRows(1); s.setFrozenColumns(1);
  s.setColumnWidth(1, 130);
  const fmt = { A: DATE, B: MONEY, C: MONEY, D: INT, E: MONEY, F: MONEY, G: MONEY, H: X, I: MONEY, J: INT, K: PCT, L: INT, M: INT, N: INT, O: INT, P: INT, Q: INT, R: INT, S: INT, T: INT, U: '0.0%', V: INT, W: INT, X: INT, Y: INT, Z: INT, AA: MONEY, AB: MONEY, AC: MONEY, AD: MONEY, AE: MONEY, AF: MONEY, AG: MONEY, AH: MONEY, AI: MONEY, AJ: MONEY };
  Object.keys(fmt).forEach((c) => s.getRange(c + '2:' + c).setNumberFormat(fmt[c]));
  s.getRange('C2:H').setBackground(SOFT);
  for (let c = 2; c <= DAILY_HEADERS.length; c++) s.setColumnWidth(c, 104);
  // keep the columns people read in view; inputs and helpers go into groups that open with +
  [[2, 1], [5, 1], [10, 2], [15, 6], [25, DAILY_HEADERS.length - 24]].forEach((g) => {
    try {
      if (s.getColumnGroupDepth(g[0]) === 0) s.getRange(1, g[0], 1, g[1]).shiftColumnGroupDepth(1);
      s.getColumnGroup(g[0], 1).collapse();
    } catch (e) { /* grouping is cosmetic */ }
  });
  const roas = s.getRange('H2:H'), profit = s.getRange('G2:G');
  s.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenNumberLessThan(1).setBackground(BAD_BG).setFontColor(BAD).setRanges([roas]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThanOrEqualTo(1.5).setBackground(GOOD_BG).setFontColor(GOOD).setRanges([roas]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenNumberBetween(1, 1.5).setBackground(MEH_BG).setRanges([roas]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenNumberLessThan(0).setFontColor(BAD).setRanges([profit]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThan(0).setFontColor(GOOD).setRanges([profit]).build(),
  ]);
}

/** Dashboard rows: the period table starts at ROW.head. The hidden "Chart data" tab reads some of these. */
const ROW = { head: 8, from: 9, to: 10, spend: 11, rev: 12, profit: 13, roas: 14, sales: 15, cps: 16, rps: 17, adSales: 18, meta: 19, metaSaw: 20, visitors: 21, conv: 22, gifts: 23, saw: 24, tapped: 25, free: 26, prodTitle: 29 };
/** The Dashboard's filters (row 3). */
const PERIODS = ['Last 7 days', 'Last 14 days', 'Last 30 days', 'This month', 'Last month', 'Yesterday', 'Today', 'Custom dates'];
const ALL_ADS = 'All ads';
/** Gift types (the gift's occasion) with the names the sheet shows. */
const PRODUCT_NAME = { apology: 'Sorry', birthday: 'Birthday', iloveyou: 'I love you', newyear: 'New Year', love: 'Love', proposal: 'Proposal', anniversary: 'Anniversary', missyou: 'Miss you', thanks: 'Thank you', congratulations: 'Congrats', wedding: 'Wedding', deleted: 'Deleted gift', unknown: 'Not known' };
/** The rows of "By product": products with a campaign first, then the rest, then "Other" for anything new. [key, name, campaign or null] */
function productOrder_() {
  const withAds = CAMPAIGNS.map((c) => [c.product, PRODUCT_NAME[c.product] || c.name, c.name]);
  const rest = Object.keys(PRODUCT_NAME).filter((k) => k !== 'unknown' && !CAMPAIGNS.some((c) => c.product === k)).map((k) => [k, PRODUCT_NAME[k], null]);
  return withAds.concat(rest, [['', 'Other', null]]);
}
const PROD_FIRST = ROW.prodTitle + 2;
/** Writes sales per product per day (GET /api/admin/daily "products", migration 0014) into the hidden "Product data" tab. */
function writeProducts_(ss, rows) {
  const s = tab_(ss, TAB.products, 7);
  s.clear();
  s.getRange('A1:F1').setValues([['Date', 'Product', 'Name', 'Sales', 'From ad clicks', 'Revenue']]);
  if (rows.length) {
    s.getRange(2, 1, rows.length, 6).setValues(rows.map((r) => [dateOf_(r.day), r.product, PRODUCT_NAME[r.product] || r.product, Number(r.sales) || 0, Number(r.ad_sales) || 0, Number(r.revenue) || 0]));
    s.getRange(2, 1, rows.length, 1).setNumberFormat(DATE);
  }
  s.hideSheet();
}
/* "\u20b9" amount with a minus sign in front when negative, for text. */
const rs_ = (x) => `IF(${x}<0,"-\u20b9","\u20b9")&TEXT(ABS(${x}),"#,##0")`;
/* "up 12% vs the previous period" style text for a relative change cell. */
const pctDelta_ = (cell) => `IF(ISNUMBER(${cell}),IF(${cell}>=0,"\u25b2 ","\u25bc ")&TEXT(ABS(${cell}),"0%")&" vs the previous period","")`;

/** A hidden tab the charts and insights read: the last 30 days, the funnel, the gift mix, step rates, profit per campaign for 14 days, weekdays, and statistics. */
function buildChartData_(ss) {
  const s = tab_(ss, TAB.chart, 5);
  s.clear();
  const DL = `'${TAB.daily}'`, d = `'${TAB.dash}'`;
  s.getRange('A1:H1').setValues([['Date', 'Ad spend incl. GST', 'Revenue after fees', 'Profit', 'Real ROAS', 'Sales from ad clicks', 'Other sales', 'Break-even (1.0x)']]);
  s.getRange('A2').setFormula(`=IFERROR(SORT(FILTER({${DL}!A2:A,${DL}!C2:C,${DL}!F2:F,${DL}!G2:G,${DL}!H2:H,${DL}!L2:L,${DL}!M2:M},${DL}!A2:A>=TODAY()-30,${DL}!A2:A<=TODAY()),1,TRUE),"")`);
  s.getRange('H2').setFormula('=ARRAYFORMULA(IF(A2:A32="","",1))');
  s.getRange('A2:A').setNumberFormat('d mmm');
  // the funnel for the period picked on the Dashboard (whole site, whatever campaign is picked)
  s.getRange('J1:K6').setValues([
    ['Step (period picked)', 'People'],
    ['Visitors', `=${d}!D${ROW.visitors}`], ['Gifts made', `=${d}!D${ROW.gifts}`], ['Saw the price', `=${d}!D${ROW.saw}`], ['Tapped pay', `=${d}!D${ROW.tapped}`],
    ['Paid', `=SUMIFS(${DL}!D:D,${DL}!A:A,">="&${d}!D${ROW.from},${DL}!A:A,"<="&${d}!D${ROW.to})`],
  ]);
  // sales by product for the period picked (the pie), from the Dashboard's "By product" table
  const items = productOrder_();
  s.getRange(1, 13, items.length + 1, 2).setValues([['Product (period picked)', 'Sales']].concat(items.map((it, i) => [it[1], `=MAX(0,${d}!C${PROD_FIRST + i})`])));
  // how many people get through each step; the smallest is the biggest leak
  s.getRange('P1:Q5').setValues([
    ['Step', 'Get through'],
    ['visitors who make a gift', '=IF(K2>0,K3/K2,1)'],
    ['gift makers who reach the price', '=IF(K3>0,K4/K3,1)'],
    ['people who see the price and tap pay', '=IF(K4>0,K5/K4,1)'],
    ['people who tap pay and finish paying', '=IF(K5>0,K6/K5,1)'],
  ]);
  // profit per campaign and for everything, the last 14 full days, oldest first (sparklines and the campaign chart)
  s.getRange('S1:W1').setValues([['Date'].concat(CAMPAIGNS.map((c) => c.name), ['All'])]);
  s.getRange('S2').setFormula(`=IFERROR(SORT(FILTER({${DL}!A2:A,${DL}!AG2:AG,${DL}!AH2:AH,${DL}!AI2:AI,${DL}!G2:G},${DL}!A2:A>=TODAY()-14,${DL}!A2:A<=TODAY()-1),1,TRUE),"")`);
  s.getRange('S2:S').setNumberFormat('d mmm');
  // average sales and profit by weekday over the last 8 full weeks
  const days = `${DL}!$A$2:$A$500`, col = (c) => `${DL}!$${c}$2:$${c}$500`, win = `(${days}>=TODAY()-56)*(${days}<TODAY())`;
  s.getRange('Y1:AA1').setValues([['Weekday', 'Avg sales', 'Avg profit']]);
  ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach((w, i) => {
    const on = `${win}*(WEEKDAY(${days},2)=${i + 1})`, n = `SUMPRODUCT(${on})`;
    s.getRange(2 + i, 25, 1, 3).setValues([[w, `=IFERROR(SUMPRODUCT(${on}*${col('D')})/${n},0)`, `=IFERROR(SUMPRODUCT(${on}*${col('G')})/${n},0)`]]);
  });
  // the filters' lists and the campaign picked (1 = all ads)
  s.getRange('AF1:AH1').setValues([['Campaign #', 'Campaigns', 'Periods']]);
  s.getRange('AF2').setFormula(`=IFERROR(MATCH(${d}!K3,AG2:AG${2 + CAMPAIGNS.length},0),1)`);
  s.getRange(2, 33, CAMPAIGNS.length + 1, 1).setValues([[ALL_ADS]].concat(CAMPAIGNS.map((c) => [c.name])));
  s.getRange(2, 34, PERIODS.length, 1).setValues(PERIODS.map((p) => [p]));
  // statistics. Spend vs revenue on the last 30 full days with ads: least-squares line and correlation
  const ads = `(${days}>=TODAY()-30)*(${days}<TODAY())*(${col('AJ')}>0)`, x = col('AJ'), y = col('F');
  const yday = `(${days}>=TODAY()-29)*(${days}<=TODAY()-2)`; // the 28 days before yesterday
  const sd = (v) => `SQRT((AK12*SUMPRODUCT(${yday}*${v}^2)-SUMPRODUCT(${yday}*${v})^2)/(AK12*(AK12-1)))`;
  s.getRange('AJ1:AK19').setValues([
    ['Statistic', 'Value'],
    ['Days with ads (last 30)', `=SUMPRODUCT(${ads})`],
    ['Sum spend', `=SUMPRODUCT(${ads}*${x})`],
    ['Sum revenue', `=SUMPRODUCT(${ads}*${y})`],
    ['Sum spend x revenue', `=SUMPRODUCT(${ads}*${x}*${y})`],
    ['Sum spend squared', `=SUMPRODUCT(${ads}*${x}^2)`],
    ['Sum revenue squared', `=SUMPRODUCT(${ads}*${y}^2)`],
    ['Marginal ROAS (slope)', '=IFERROR((AK2*AK5-AK3*AK4)/(AK2*AK6-AK3^2),"")'],
    ['Revenue a day with no ads (intercept)', '=IFERROR((AK4-AK8*AK3)/AK2,"")'],
    ['Correlation r', '=IFERROR((AK2*AK5-AK3*AK4)/SQRT((AK2*AK6-AK3^2)*(AK2*AK7-AK4^2)),"")'],
    ['Average ROAS', '=IFERROR(AK4/AK3,"")'],
    ['Days before yesterday (28)', `=SUMPRODUCT(${yday})`],
    ['Typical sales a day', `=IFERROR(SUMPRODUCT(${yday}*${col('D')})/AK12,"")`],
    ['Sales spread (sd)', `=IFERROR(${sd(col('D'))},"")`],
    ['Yesterday sales', `=SUMIFS(${DL}!D:D,${DL}!A:A,TODAY()-1)`],
    ['Sales z-score', '=IFERROR((AK15-AK13)/AK14,"")'],
    ['Typical profit a day', `=IFERROR(SUMPRODUCT(${yday}*${col('G')})/AK12,"")`],
    ['Profit spread (sd)', `=IFERROR(${sd(col('G'))},"")`],
    ['Yesterday profit', `=SUMIFS(${DL}!G:G,${DL}!A:A,TODAY()-1)`],
  ]);
  s.hideSheet();
}

function buildDashboard_(ss) {
  const s = tab_(ss, TAB.dash, 0);
  // keep the filters someone picked across a rebuild
  const kept = s.getRange('A3:K3').getValues()[0];
  const keep = { period: PERIODS.indexOf(kept[1]) >= 0 ? kept[1] : PERIODS[0], from: kept[4] instanceof Date ? kept[4] : '', to: kept[6] instanceof Date ? kept[6] : '',
    campaign: [ALL_ADS].concat(CAMPAIGNS.map((c) => c.name)).indexOf(kept[10]) >= 0 ? kept[10] : ALL_ADS };
  s.getCharts().forEach((c) => s.removeChart(c));
  s.getRange(1, 1, s.getMaxRows(), s.getMaxColumns()).breakApart();
  s.clear();
  s.getRange(1, 1, s.getMaxRows(), s.getMaxColumns()).clearDataValidations();
  s.setHiddenGridlines(true);
  const D = `'${TAB.daily}'`, C = `'${TAB.chart}'`, P = ROW, MUTED = '#8a6b78', CI = `${C}!$AF$2`;
  const days = `($D$${P.to}-$D$${P.from}+1)`;

  s.getRange('A1').setValue('Kholona \u00b7 daily money').setFontSize(20).setFontWeight('bold').setFontColor(INK);
  s.getRange('A2').setFormula(`="Updated "&IF('${TAB.settings}'!B10="","never (Kholona \u2192 Refresh now)",TEXT('${TAB.settings}'!B10,"d mmm, h:mm am/pm"))&" \u00b7 revenue is real payments, not Meta\u2019s count \u00b7 "&'${TAB.settings}'!B11`).setFontColor(MUTED);

  // ---- filters (row 3)
  const list = (values) => SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build();
  const dateRule = SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).setHelpText('A date, like 1 Dec 2026').build();
  s.getRange('A3').setValue('\u{1f4c5} Period').setFontWeight('bold').setFontColor(INK).setHorizontalAlignment('right');
  s.getRange('B3:C3').merge().setValue(keep.period).setDataValidation(list(PERIODS));
  s.getRange('D3').setValue('custom from').setFontColor(MUTED).setHorizontalAlignment('right');
  s.getRange('E3').setValue(keep.from).setDataValidation(dateRule).setNumberFormat('d mmm yyyy');
  s.getRange('F3').setValue('to').setFontColor(MUTED).setHorizontalAlignment('right');
  s.getRange('G3').setValue(keep.to).setDataValidation(dateRule).setNumberFormat('d mmm yyyy');
  s.getRange('J3').setValue('\u{1f3af} Campaign').setFontWeight('bold').setFontColor(INK).setHorizontalAlignment('right');
  s.getRange('K3:L3').merge().setValue(keep.campaign).setDataValidation(list([ALL_ADS].concat(CAMPAIGNS.map((c) => c.name))));
  s.getRange('M3:R3').merge().setFormula(`="Showing "&TEXT($D$${P.from},"d mmm")&" \u2013 "&TEXT($D$${P.to},"d mmm")&" ("&${days}&" days) vs "&TEXT($E$${P.from},"d mmm")&" \u2013 "&TEXT($E$${P.to},"d mmm")&IF($K$3="${ALL_ADS}",""," \u00b7 "&$K$3&" only")`).setFontColor(MUTED).setFontSize(9);
  [s.getRange('B3:C3'), s.getRange('E3'), s.getRange('G3'), s.getRange('K3:L3')].forEach((r) => r.setBackground('#ffffff').setFontWeight('bold').setFontColor(PINK).setHorizontalAlignment('center')
    .setBorder(true, true, true, true, null, null, PINK, SpreadsheetApp.BorderStyle.SOLID));
  s.getRange('A3:R3').setVerticalAlignment('middle');
  s.getRange('B3').setNote('Pick a period: the tiles, the campaign table, the second and third columns below and most insights follow it. "Custom dates" uses the two dates on the right.');
  s.getRange('K3').setNote('Pick one campaign to see only its ad spend, revenue, profit, ROAS, sales and cost per sale. Site rows (visitors, funnel) stay for everyone.');
  s.setRowHeight(3, 30);

  // ---- the period table (left). D = the period picked, E = the same number of days just before it
  const k = `MATCH($B$3,{${PERIODS.map((p) => `"${p}"`).join(',')}},0)`;
  const from = `=CHOOSE(${k},TODAY()-7,TODAY()-14,TODAY()-30,EOMONTH(TODAY(),-1)+1,EOMONTH(TODAY(),-2)+1,TODAY()-1,TODAY(),IF(ISNUMBER($E$3),$E$3,TODAY()-7))`;
  const to = `=CHOOSE(${k},TODAY()-1,TODAY()-1,TODAY()-1,TODAY(),EOMONTH(TODAY(),-1),TODAY()-1,TODAY(),IF(ISNUMBER($G$3),MAX($G$3,D${P.from}),TODAY()-1))`;
  s.getRange(`A${P.head}:H${P.to}`).setValues([
    [`=$K$3`, `Today so far`, 'Yesterday', `=IF($B$3="Custom dates",TEXT(D${P.from},"d mmm")&" \u2013 "&TEXT(D${P.to},"d mmm"),$B$3)`, `="Previous "&${days}&" days"`, 'Change', 'Last 30 days', 'This month'],
    ['from', '=TODAY()', '=TODAY()-1', from, `=D${P.from}-${days}`, '', '=TODAY()-30', '=EOMONTH(TODAY(),-1)+1'],
    ['to', '=TODAY()', '=TODAY()-1', to, `=D${P.from}-1`, '', '=TODAY()-1', '=TODAY()'],
  ]);
  header_(s.getRange(`A${P.head}:H${P.head}`));
  s.getRange(`D${P.head}`).setBackground(PINK);
  s.getRange(`A${P.from}:H${P.to}`).setFontColor('#a38f98').setFontSize(9).setNumberFormat('d mmm');
  const sum = (col, c) => `=SUMIFS(${D}!$${col}:$${col},${D}!$A:$A,">="&${c}$${P.from},${D}!$A:$A,"<="&${c}$${P.to})`;
  // the campaign filter: all ads, or one campaign's column
  const pick = (cols) => `CHOOSE(${CI},${cols.map((x) => `${D}!$${x}:$${x}`).join(',')})`;
  const sumC = (cols, c) => `=SUMIFS(${pick(cols)},${D}!$A:$A,">="&${c}$${P.from},${D}!$A:$A,"<="&${c}$${P.to})`;
  const SPEND = ['C', 'AA', 'AB', 'AC'], REV = ['F', 'AD', 'AE', 'AF'], SALES = ['D'].concat(CAMPAIGNS.map((c) => c.sales));
  const up = 1, down = -1, flat = 0, U = '"\u25b2 ', V = '"\u25bc ';
  const dPct = `${U}"0%;${V}"0%;"\u2013"`, dMoney = `${U}\u20b9"#,##0;${V}\u20b9"#,##0;"\u2013"`, dX = `${U}"0.00"x";${V}"0.00"x";"\u2013"`, dPts = `${U}"0.0%;${V}"0.0%;"\u2013"`;
  const metrics = [
    ['spend', 'Ad spend (incl. GST)', (c) => sumC(SPEND, c), MONEY, dPct, 'pct', flat],
    ['rev', 'Revenue after fees', (c) => sumC(REV, c), MONEY, dPct, 'pct', up],
    ['profit', 'Profit', (c) => `=${c}${P.rev}-${c}${P.spend}`, MONEY, dMoney, 'abs', up],
    ['roas', 'Real ROAS', (c) => `=IF(${c}${P.spend}>0,${c}${P.rev}/${c}${P.spend},"\u2013")`, X, dX, 'abs', up],
    ['sales', 'Sales', (c) => sumC(SALES, c), INT, dPct, 'pct', up],
    ['cps', 'Cost per sale', (c) => `=IF(AND(${c}${P.spend}>0,${c}${P.sales}>0),${c}${P.spend}/${c}${P.sales},"\u2013")`, MONEY, dPct, 'pct', down],
    ['rps', 'Revenue per sale (all)', (c) => `=IFERROR(${sum('E', c).slice(1)}/${sum('D', c).slice(1)},"\u2013")`, MONEY, dPct, 'pct', up],
    ['adSales', 'Sales from ad clicks (all)', (c) => sum('L', c), INT, dPct, 'pct', up],
    ['meta', 'Meta purchases (all)', (c) => sum('J', c), INT, dPct, 'pct', flat],
    ['metaSaw', 'Meta saw', (c) => `=IFERROR(IF(${c}${P.meta}>0,${c}${P.meta}/${sum('D', c).slice(1)},"\u2013"),"\u2013")`, PCT, dPts, 'abs', flat],
    ['visitors', 'Visitors', (c) => sum('N', c), INT, dPct, 'pct', up],
    ['conv', 'Visitor \u2192 sale', (c) => `=IF(${c}${P.visitors}>0,${sum('D', c).slice(1)}/${c}${P.visitors},"\u2013")`, '0.0%', dPts, 'abs', up],
    ['gifts', 'Gifts made', (c) => sum('Q', c), INT, dPct, 'pct', up],
    ['saw', 'Saw the price', (c) => sum('R', c), INT, dPct, 'pct', up],
    ['tapped', 'Tapped pay', (c) => sum('S', c), INT, dPct, 'pct', up],
    ['free', 'Free-code unlocks', (c) => sum('Z', c), INT, dPct, 'pct', flat],
  ];
  const better = [], worse = [];
  metrics.forEach((m) => {
    const r = P[m[0]], now = `D${r}`, before = `E${r}`;
    s.getRange(r, 1).setValue(m[1]).setFontWeight('bold').setFontColor(INK);
    ['B', 'C', 'D', 'E', 'G', 'H'].forEach((c) => s.getRange(c + r).setFormula(m[2](c)).setNumberFormat(m[3]));
    s.getRange('F' + r).setFormula(m[5] === 'pct'
      ? `=IF(AND(ISNUMBER(${now}),ISNUMBER(${before})),IF(${before}=0,"\u2013",${now}/${before}-1),"\u2013")`
      : `=IF(AND(ISNUMBER(${now}),ISNUMBER(${before})),${now}-${before},"\u2013")`).setNumberFormat(m[4]);
    if (m[6] === up) better.push(s.getRange('F' + r));
    if (m[6] === down) worse.push(s.getRange('F' + r));
  });
  for (let r = P.spend; r <= P.free; r += 2) s.getRange(`A${r}:H${r}`).setBackground('#fcf7f9');
  s.getRange(`D${P.spend}:D${P.free}`).setBackground('#fdeaf1');
  s.getRange(`A${P.spend}:H${P.free}`).setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID).setVerticalAlignment('middle');
  s.getRange(`B${P.spend}:H${P.free}`).setHorizontalAlignment('right');
  s.getRange(`A${P.rev}:H${P.roas}`).setFontWeight('bold').setFontSize(12);
  s.getRange(`E${P.spend}:F${P.free}`).setFontColor(MUTED);
  for (let r = P.spend; r <= P.free; r++) s.setRowHeight(r, 32);
  s.getRange(`A${P.free + 1}:H${P.free + 1}`).merge().setValue('The campaign filter changes the first six rows. Rows marked (all), and the site rows below them, are always for everyone.').setFontColor(MUTED).setFontSize(9);

  // ---- tiles: the period picked at a glance
  const ps = `IF(ISNUMBER(G${P.rps}),G${P.rps},PRICE)*(1-FEE)`; // what one sale leaves after the Razorpay fee, from now on
  const tiles = [
    ['A', 'A', 'Profit', `=D${P.profit}`, MONEY, `=IF(ISNUMBER(F${P.profit}),IF(F${P.profit}>=0,"\u25b2 \u20b9","\u25bc \u20b9")&TEXT(ABS(F${P.profit}),"#,##0")&" vs the previous period","")`],
    ['B', 'C', 'Real ROAS', `=D${P.roas}`, X, `=IF(ISNUMBER(D${P.roas}),IF(D${P.roas}>=1.5,"Making money",IF(D${P.roas}>=1,"Near break-even","Losing money")),"Needs ad spend")&IF(ISNUMBER(F${P.roas})," \u00b7 "&IF(F${P.roas}>=0,"\u25b2 ","\u25bc ")&TEXT(ABS(F${P.roas}),"0.00")&"x","")`],
    ['D', 'E', 'Sales', `=D${P.sales}`, INT, `=TEXT(D${P.sales}/${days},"0.0")&" a day"&IF(ISNUMBER(F${P.sales})," \u00b7 "&IF(F${P.sales}>=0,"\u25b2 ","\u25bc ")&TEXT(ABS(F${P.sales}),"0%"),"")`],
    ['F', 'H', 'Month-end profit (forecast)', `=H${P.profit}+(EOMONTH(TODAY(),0)-TODAY())*D${P.profit}/${days}`, MONEY, `="So far "&${rs_('H' + P.profit)}&", plus "&(EOMONTH(TODAY(),0)-TODAY())&" more days at the pace of the period picked"`],
    ['J', 'L', 'Cost per sale', `=D${P.cps}`, MONEY, `=${pctDelta_('F' + P.cps)}`],
    ['M', 'O', 'Break-even cost per sale', `=${ps}`, MONEY, `="In Ads Manager: cost per purchase under "&${rs_('M5/(1+GST)')}&" (before GST)"`],
    ['P', 'R', 'Visitor \u2192 sale', `=D${P.conv}`, '0.0%', `=IF(ISNUMBER(F${P.conv}),IF(F${P.conv}>=0,"\u25b2 ","\u25bc ")&TEXT(ABS(F${P.conv})*100,"0.0")&" pts vs the previous period","")`],
  ];
  tiles.forEach((t) => {
    const row = (n) => { const r = s.getRange(`${t[0]}${n}:${t[1]}${n}`); return t[0] === t[1] ? r : r.merge(); };
    row(4).setValue(t[2].toUpperCase()).setFontSize(9).setFontWeight('bold').setFontColor(MUTED);
    row(5).setFormula(t[3]).setNumberFormat(t[4]).setFontSize(22).setFontWeight('bold').setFontColor(INK);
    row(6).setFormula(t[5]).setFontSize(9).setFontColor(MUTED).setWrap(true);
    s.getRange(`${t[0]}4:${t[1]}6`).setBackground(SOFT).setHorizontalAlignment('center').setVerticalAlignment('middle')
      .setBorder(true, true, true, true, null, null, '#ffffff', SpreadsheetApp.BorderStyle.SOLID_THICK);
  });
  s.setRowHeight(4, 24); s.setRowHeight(5, 44); s.setRowHeight(6, 34);

  // ---- by campaign (right), for the period picked: sales matched by gift type, revenue after fees by day
  s.getRange('J8').setFormula(`="By campaign \u00b7 "&D${P.head}`).setFontWeight('bold').setFontColor(PINK).setFontSize(13);
  s.getRange('J9:R9').setValues([['Campaign', 'Ad spend', 'Sales', 'Revenue', 'Profit', 'Real ROAS', 'Cost per sale', 'Profit, 14 days', 'What to do']]);
  header_(s.getRange('J9:R9'));
  const inP = (col) => `SUMIFS(${D}!$${col}:$${col},${D}!$A:$A,">="&$D$${P.from},${D}!$A:$A,"<="&$D$${P.to})`;
  const spark = (col) => `=SPARKLINE(${C}!${col}2:${col}15,{"charttype","column";"color","${GOOD}";"negcolor","${BAD}"})`;
  const verdict = (r) => `=IF(N(K${r})=0,"\u26aa Not running",IF(AND(L${r}=0,K${r}>=2*$M$5),"\u{1f534} Pause: no sales yet",IF(AND(L${r}<3,K${r}<3*$M$5),"\u26aa Too early to judge",IF(O${r}>=1.5,"\u{1f7e2} Scale budget +20%",IF(O${r}>=1,"\u{1f7e1} Hold, test new creatives","\u{1f534} Cut budget or pause")))))`;
  const row4 = (r, spend, sales, rev, sp) => [spend, sales, rev, `=M${r}-K${r}`, `=IF(K${r}>0,M${r}/K${r},"\u2013")`, `=IF(AND(K${r}>0,L${r}>0),K${r}/L${r},"\u2013")`, spark(sp), verdict(r)];
  CAMPAIGNS.forEach((c, i) => {
    const r = 10 + i;
    s.getRange(r, 10, 1, 9).setFormulas([[`="${c.name}"`].concat(row4(r, `=${inP(SPEND[i + 1])}`, `=${inP(c.sales)}`, `=${inP(REV[i + 1])}`, ['T', 'U', 'V'][i]))]);
  });
  const tr = 10 + CAMPAIGNS.length, camp = `J10:J${tr - 1}`, cSpend = `K10:K${tr - 1}`, cRoas = `O10:O${tr - 1}`;
  s.getRange(tr, 10, 1, 9).setFormulas([[`="${ALL_ADS}"`].concat(row4(tr, `=${inP('C')}`, `=${inP('D')}`, `=${inP('F')}`, 'W'))]);
  [['K', MONEY], ['L', INT], ['M', MONEY], ['N', MONEY], ['O', X], ['P', MONEY]].forEach((f) => s.getRange(`${f[0]}10:${f[0]}${tr}`).setNumberFormat(f[1]));
  s.getRange(`K10:P${tr}`).setHorizontalAlignment('right');
  s.getRange(`J10:R${tr}`).setVerticalAlignment('middle').setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
  s.getRange(`J10:J${tr}`).setFontWeight('bold');
  s.getRange(`J${tr}:R${tr}`).setFontWeight('bold').setBackground('#fcf7f9').setBorder(true, null, null, null, null, null, INK, SpreadsheetApp.BorderStyle.SOLID);
  s.getRange(`J${tr + 1}:R${tr + 1}`).merge().setWrap(true).setVerticalAlignment('top');
  s.getRange(`J${tr + 1}`).setValue('Revenue is after fees. Sales are matched by gift (Sorry ad \u2192 Sorry gifts, Birthday ad \u2192 Birthday gifts, I love you ad \u2192 I love you gifts), so a gift\u2019s organic sales count for its campaign. "What to do" waits for 3 sales or 3\u00d7 the break-even spend: below that, ROAS is mostly luck. Scale in +20% steps every 2\u20133 days so Meta does not restart learning.').setFontColor(MUTED).setFontSize(9);
  s.setRowHeight(tr + 1, 44);

  // ---- what the numbers say (right)
  const best = `SORT(FILTER({${D}!A2:A,${D}!G2:G},${D}!A2:A>=G${P.from},${D}!A2:A<=G${P.to}),2,FALSE)`;
  const st = (n) => `${C}!$AK$${n}`, paid = `${C}!$K$6`, label = `$D$${P.head}`, mid = `IF($B$3="Custom dates",$D$${P.head},LOWER($B$3))`;
  const bestR = `MAXIFS(${cRoas},${cSpend},">0")`, worstR = `MINIFS(${cRoas},${cSpend},">0")`, worstSpend = `INDEX(${cSpend},MATCH(${worstR},${cRoas},0))`;
  const minQ = `MIN(${C}!Q2:Q5)`;
  const pItems = productOrder_(), pLast = PROD_FIRST + pItems.length - 1, pTot = pLast + 1, pNoAd = PROD_FIRST + CAMPAIGNS.length;
  const insights = [
    // 1. the verdict for the period picked
    `=IF(D${P.spend}=0,"No ad spend in "&${mid}&". Connect Meta (Kholona menu) or type it in \u2018Ad spend\u2019.",IF(D${P.roas}>=1.5,"\u2705 "&${label}&" made money: real ROAS "&TEXT(D${P.roas},"0.00")&"x, profit "&${rs_('D' + P.profit)}&". Raise the best campaign\u2019s budget by about 20% every 2\u20133 days, not all at once.",IF(D${P.roas}>=1,"\u{1f7e1} "&${label}&" is near break-even: real ROAS "&TEXT(D${P.roas},"0.00")&"x. Test 2\u20133 new hooks before spending more.","\u{1f534} "&${label}&" lost "&${rs_('-D' + P.profit)}&" (real ROAS "&TEXT(D${P.roas},"0.00")&"x). Pause the weakest campaign, or fix the biggest leak below.")))`,
    // 2. break-even pace
    `=IF(N(D${P.spend})=0,"","\u{1f3af} Break-even pace: at "&${rs_(`D${P.spend}/${days}`)}&" of ads a day you need "&TEXT(D${P.spend}/${days}/$M$5,"0.0")&" sales a day; you made "&TEXT(D${P.sales}/${days},"0.0")&" ("&TEXT(D${P.sales}/(D${P.spend}/$M$5)-1,"+0%;-0%")&").")`,
    // 3. move budget from the weakest to the best campaign
    `=IF(COUNTIF(${cSpend},">0")<2,"",IFERROR(IF(${bestR}-${worstR}<0.3,"\u2696\ufe0f Campaigns perform alike (real ROAS within 0.3x), so keep the split.","\u{1f500} If "&INDEX(${camp},MATCH(${worstR},${cRoas},0))&"\u2019s "&${rs_(worstSpend)}&" had gone to "&INDEX(${camp},MATCH(${bestR},${cRoas},0))&" at its "&TEXT(${bestR},"0.00")&"x, profit would be about "&${rs_(`${worstSpend}*(${bestR}-${worstR})`)}&" higher. Returns fall as a budget grows, so move 20\u201330% at a time."),""))`,
    // 4. spend in no campaign column
    `=IF(${inP('C')}-SUM(${cSpend})>1,"\u26a0\ufe0f "&${rs_(`${inP('C')}-SUM(${cSpend})`)}&" of ad spend in "&${mid}&" is in no campaign column: days typed as one total, or a Meta campaign whose name matches no word in Settings rows 14\u201316 (add one, then Kholona \u2192 Refresh now).","")`,
    // 5. marginal ROAS: what the next rupee of budget returns (least squares on the last 30 days)
    `=IF(N(${st(2)})<10,"","\u{1f4c8} Next rupee, last 30 days ("&${st(2)}&" days with ads): each extra \u20b9100 of daily spend came with "&${rs_(`${st(8)}*100`)}&" more revenue after fees, a marginal ROAS of "&TEXT(${st(8)},"0.00")&"x (average "&TEXT(${st(11)},"0.00")&"x). "&IF(ABS(${st(10)})<0.3,"The link is weak (r = "&TEXT(${st(10)},"0.00")&"): budget is not what moves sales, creatives and offers are.",IF(${st(8)}<1,"More budget likely loses money: improve creatives before scaling.",IF(${st(8)}>=${st(11)},"Room to scale: extra spend has returned at least the average.","Scale slowly: extra spend returns less than the average."))&" Without ads: about "&${rs_(`MAX(0,${st(9)})`)}&" a day."))`,
    // 6. was yesterday unusual? (z-score against the 28 days before it)
    `=IF(N(${st(12)})<14,"",IF(ABS(N(${st(16)}))>=1.5,IF(${st(16)}>0,"\u{1f680} ","\u{1f6a8} ")&"Yesterday was unusual: "&${st(15)}&" sales vs a typical "&TEXT(${st(13)},"0.0")&" \u00b1 "&TEXT(${st(14)},"0.0")&" (z = "&TEXT(${st(16)},"0.0")&"), profit "&${rs_(st(19))}&" vs "&${rs_(st(17))}&". "&IF(${st(16)}>0,"Find what changed (creative, audience, a post) and do more of it.","Check the ads, the checkout and Razorpay for a problem."),"\u{1f4ca} Yesterday was a normal day: "&${st(15)}&" sales vs a typical "&TEXT(${st(13)},"0.0")&" \u00b1 "&TEXT(${st(14)},"0.0")&"."))`,
    // 7. the biggest leak, and what fixing it is worth
    `=IF(D${P.visitors}=0,"","\u{1f573}\ufe0f Biggest leak: only "&TEXT(${minQ},"0%")&" of "&INDEX(${C}!P2:P5,MATCH(${minQ},${C}!Q2:Q5,0))&". Lifting it by 10 points would add about "&TEXT(${paid}*0.1/${minQ},"0")&" sales and "&${rs_(`${paid}*0.1/${minQ}*$M$5`)}&" profit in the same period, with no extra ad spend.")`,
    // 8. the funnel
    `="\u{1f9ed} Funnel, "&${label}&": "&TEXT(D${P.visitors},"#,##0")&" visitors \u2192 "&TEXT(D${P.gifts},"#,##0")&" made a gift \u2192 "&TEXT(D${P.saw},"#,##0")&" saw the price \u2192 "&TEXT(D${P.tapped},"#,##0")&" tapped pay \u2192 "&TEXT(${paid},"#,##0")&" paid."`,
    // 9. Meta's count against real sales
    `=IF(${paid}=0,"No sales in "&${mid}&" yet.",IF(D${P.meta}=0,"\u{1f441}\ufe0f Meta reported no purchases in "&${mid}&". Judge ads by real ROAS here.","\u{1f441}\ufe0f Meta counted "&TEXT(D${P.meta},"0")&" of your "&TEXT(${paid},"0")&" real sales ("&TEXT(D${P.meta}/${paid},"0%")&"). Judge ads by real ROAS here, not Meta\u2019s ROAS."))`,
    // 10. weekdays
    `=IF(SUM(${C}!Z2:Z8)=0,"","\u{1f4c6} Weekdays, last 8 weeks: best "&INDEX(${C}!Y2:Y8,MATCH(MAX(${C}!AA2:AA8),${C}!AA2:AA8,0))&" ("&${rs_(`MAX(${C}!AA2:AA8)`)}&" profit a day on average), weakest "&INDEX(${C}!Y2:Y8,MATCH(MIN(${C}!AA2:AA8),${C}!AA2:AA8,0))&" ("&${rs_(`MIN(${C}!AA2:AA8)`)}&"). Few sales a day make this noisy: time new creatives by it, do not switch ads off.")`,
    // 11. the top product, and the best day
    `=IF(N(C${pTot})=0,"","\u{1f3c6} Top product in "&${mid}&": "&INDEX(A${PROD_FIRST}:A${pLast},MATCH(MAX(C${PROD_FIRST}:C${pLast}),C${PROD_FIRST}:C${pLast},0))&" ("&TEXT(MAX(C${PROD_FIRST}:C${pLast})/C${pTot},"0%")&" of sales).")&IFERROR(" Best day in the last 30: "&TEXT(INDEX(${best},1,1),"ddd d mmm")&" ("&${rs_(`INDEX(${best},1,2)`)}&" profit).","")`,
    // 12. products that sell with no ads at all
    `=IF(SUM(C${pNoAd}:C${pLast})<=0,"","\u{1f331} Products without ads sold "&SUM(C${pNoAd}:C${pLast})&" in "&${mid}&" ("&${rs_(`SUM(F${pNoAd}:F${pLast})`)}&" after fees, "&TEXT(SUM(C${pNoAd}:C${pLast})/MAX(1,C${pTot}),"0%")&" of sales), all organic. Top: "&INDEX(A${pNoAd}:A${pLast},MATCH(MAX(C${pNoAd}:C${pLast}),C${pNoAd}:C${pLast},0))&" ("&MAX(C${pNoAd}:C${pLast})&"). One that keeps selling with no ads is worth a small test campaign (\u20b9300\u2013500 a day for 4\u20135 days).")`,
  ];
  const i0 = tr + 3;
  s.getRange(`J${i0 - 1}`).setValue('What the numbers say').setFontWeight('bold').setFontColor(PINK).setFontSize(13);
  insights.forEach((f, i) => {
    s.getRange(i0 + i, 10, 1, 9).merge().setWrap(true).setVerticalAlignment('middle');
    s.getRange(i0 + i, 10).setFormula(f);
    if (i0 + i > P.free) s.setRowHeight(i0 + i, 32);
  });
  s.getRange(`J${i0}:R${i0 + insights.length - 1}`).setBackground(SOFT).setFontColor(INK)
    .setBorder(null, null, null, null, null, true, '#ffffff', SpreadsheetApp.BorderStyle.SOLID);

  // ---- by product (left) for the period picked: every gift type, with or without ads
  const PD = `'${TAB.products}'`, pr0 = P.prodTitle;
  const pSum = (col, key, f, t) => `SUMIFS(${PD}!$${col}:$${col},${PD}!$A:$A,">="&${f},${PD}!$A:$A,"<="&${t}${key ? `,${PD}!$B:$B,"${key}"` : ''})`;
  const now = [`$D$${P.from}`, `$D$${P.to}`], was = [`$E$${P.from}`, `$E$${P.to}`], feeFrom = `MAX($D$${P.from},INT(FEE_FROM))`;
  const afterFees = (key) => `${pSum('F', key, ...now)}-FEE*${pSum('F', key, feeFrom, now[1])}`;
  s.getRange(`A${pr0}`).setFormula(`="By product \u00b7 "&D${P.head}`).setFontWeight('bold').setFontColor(PINK).setFontSize(13);
  s.getRange(`A${pr0 + 1}:H${pr0 + 1}`).setValues([['Product', 'Ads', 'Sales', 'From ad clicks', 'Organic', 'Revenue after fees', 'Share of sales', 'vs previous']]);
  header_(s.getRange(`A${pr0 + 1}:H${pr0 + 1}`));
  pItems.forEach((it, i) => {
    const r = PROD_FIRST + i, key = it[0], ads = it[2] ? '\u{1f4e3} ' + it[2] + ' campaign' : '\u{1f331} No ads';
    const above = (c) => (i ? `-SUM(${c}${PROD_FIRST}:${c}${r - 1})` : '');
    const f = key
      ? [`=${pSum('D', key, ...now)}`, `=${pSum('E', key, ...now)}`, `=C${r}-D${r}`, `=${afterFees(key)}`, `=IF($C$${pTot}>0,C${r}/$C$${pTot},0)`,
        `=IF(${pSum('D', key, ...was)}>0,C${r}/${pSum('D', key, ...was)}-1,IF(C${r}>0,"new","\u2013"))`]
      : [`=${pSum('D', '', ...now)}${above('C')}`, `=${pSum('E', '', ...now)}${above('D')}`, `=C${r}-D${r}`, `=${afterFees('')}${above('F')}`, `=IF($C$${pTot}>0,C${r}/$C$${pTot},0)`, '\u2013'];
    s.getRange(r, 1, 1, 8).setValues([[it[1], ads].concat(f)]);
  });
  s.getRange(pTot, 1, 1, 8).setValues([['All products', '', `=SUM(C${PROD_FIRST}:C${pLast})`, `=SUM(D${PROD_FIRST}:D${pLast})`, `=SUM(E${PROD_FIRST}:E${pLast})`, `=SUM(F${PROD_FIRST}:F${pLast})`,
    `=IF(C${pTot}>0,1,0)`, `=IF(${pSum('D', '', ...was)}>0,C${pTot}/${pSum('D', '', ...was)}-1,"\u2013")`]]);
  [['C', INT], ['D', INT], ['E', INT], ['F', MONEY], ['G', PCT], ['H', dPct]].forEach((f) => s.getRange(`${f[0]}${PROD_FIRST}:${f[0]}${pTot}`).setNumberFormat(f[1]));
  s.getRange(`A${PROD_FIRST}:H${pTot}`).setVerticalAlignment('middle').setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
  s.getRange(`C${PROD_FIRST}:H${pTot}`).setHorizontalAlignment('right');
  s.getRange(`A${PROD_FIRST}:A${pTot}`).setFontWeight('bold');
  s.getRange(`B${PROD_FIRST}:B${pLast}`).setFontColor(MUTED).setFontSize(9);
  s.getRange(`A${pTot}:H${pTot}`).setFontWeight('bold').setBackground('#fcf7f9').setBorder(true, null, null, null, null, null, INK, SpreadsheetApp.BorderStyle.SOLID);
  s.getRange(`A${pTot + 1}:H${pTot + 1}`).merge().setWrap(true).setFontColor(MUTED).setFontSize(9).setFormula(`=IF(COUNTA(${PD}!A:A)>1,"Every gift type, with or without ads. Organic = bought without a Meta ad click (WhatsApp, Instagram profile, a friend, typed the link). Pick a campaign above to see its numbers in the main table.","\u26a0\ufe0f Run supabase/migrations/0014_product_report.sql in Supabase (SQL editor), then Kholona \u2192 Refresh now, to see every product.")`);
  s.setRowHeight(pTot + 1, 34);

  // ---- where sales come from (right of "By product")
  s.getRange(`J${pr0}`).setFormula(`="Where sales come from \u00b7 "&D${P.head}`).setFontWeight('bold').setFontColor(PINK).setFontSize(13);
  s.getRange(`J${pr0 + 1}:R${pr0 + 1}`).setValues([['Source', '', '', '', 'Sales', 'Share', 'Revenue after fees', '', '']]);
  header_(s.getRange(`J${pr0 + 1}:R${pr0 + 1}`));
  const allSales = inP('D'), perSale = `IF(${allSales}>0,${inP('F')}/${allSales},0)`;
  const src = [
    ['\u{1f4e3} A Meta ad click', `=${inP('L')}`],
    ['\u{1f331} No ad click (organic, WhatsApp, a friend, typed the link)', `=${inP('M')}`],
    ['      \u21b3 on products without ads', `=MAX(0,SUM(C${pNoAd}:C${pLast}))`],
    ['\u{1f91d} With a creator\u2019s code', `=${inP('Y')}`],
  ];
  src.forEach((x, i) => {
    const r = pr0 + 2 + i;
    s.getRange(`J${r}:M${r}`).merge().setValue(x[0]);
    s.getRange(`N${r}:P${r}`).setFormulas([[x[1], `=IF(${allSales}>0,N${r}/${allSales},0)`, `=N${r}*${perSale}`]]);
  });
  const sEnd = pr0 + 1 + src.length;
  s.getRange(`N${pr0 + 2}:N${sEnd}`).setNumberFormat(INT); s.getRange(`O${pr0 + 2}:O${sEnd}`).setNumberFormat(PCT); s.getRange(`P${pr0 + 2}:P${sEnd}`).setNumberFormat(MONEY);
  s.getRange(`J${pr0 + 2}:R${sEnd}`).setVerticalAlignment('middle').setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
  s.getRange(`J${pr0 + 4}:P${pr0 + 4}`).setFontColor(MUTED);
  s.getRange(`J${sEnd + 1}:R${sEnd + 1}`).merge().setWrap(true).setFontColor(MUTED).setFontSize(9)
    .setValue('A buyer who saw an ad but came back later by typing the link counts as organic here, so ads do a little more than "A Meta ad click" shows. Revenue uses the average revenue after fees per sale.');
  s.setRowHeight(sEnd + 1, 34);

  // ---- colours
  const rule = () => SpreadsheetApp.newConditionalFormatRule();
  const twoCols = (r) => [s.getRange(`B${r}:E${r}`), s.getRange(`G${r}:H${r}`)];
  const profits = twoCols(P.profit).concat([s.getRange('A5')]), roas = twoCols(P.roas).concat([s.getRange('B5'), s.getRange(`O10:O${tr}`)]);
  const cps = s.getRange('J5'), cProfitR = s.getRange(`N10:N${tr}`), todo = s.getRange(`R10:R${tr}`);
  s.setConditionalFormatRules([
    rule().whenFormulaSatisfied(`=$C${PROD_FIRST}<=0`).setFontColor('#c9b8bf').setRanges([s.getRange(`A${PROD_FIRST}:H${pLast}`)]).build(),
    rule().whenNumberLessThan(0).setBackground(BAD_BG).setFontColor(BAD).setRanges(profits).build(),
    rule().whenNumberGreaterThan(0).setBackground(GOOD_BG).setFontColor(GOOD).setRanges(profits).build(),
    rule().whenNumberLessThan(1).setBackground(BAD_BG).setFontColor(BAD).setRanges(roas).build(),
    rule().whenNumberGreaterThanOrEqualTo(1.5).setBackground(GOOD_BG).setFontColor(GOOD).setRanges(roas).build(),
    rule().whenNumberBetween(1, 1.5).setBackground(MEH_BG).setRanges(roas).build(),
    rule().whenNumberLessThan(0).setFontColor(BAD).setRanges([cProfitR]).build(),
    rule().whenNumberGreaterThan(0).setFontColor(GOOD).setRanges([cProfitR]).build(),
    rule().whenFormulaSatisfied('=AND(ISNUMBER($J$5),$J$5<$M$5)').setBackground(GOOD_BG).setFontColor(GOOD).setRanges([cps]).build(),
    rule().whenFormulaSatisfied('=AND(ISNUMBER($J$5),$J$5>=$M$5)').setBackground(BAD_BG).setFontColor(BAD).setRanges([cps]).build(),
    rule().whenTextStartsWith('\u{1f7e2}').setBackground(GOOD_BG).setFontColor(GOOD).setRanges([todo]).build(),
    rule().whenTextStartsWith('\u{1f534}').setBackground(BAD_BG).setFontColor(BAD).setRanges([todo]).build(),
    rule().whenTextStartsWith('\u{1f7e1}').setBackground(MEH_BG).setRanges([todo]).build(),
    rule().whenNumberGreaterThan(0).setFontColor(GOOD).setRanges(better).build(),
    rule().whenNumberLessThan(0).setFontColor(BAD).setRanges(better).build(),
    rule().whenNumberLessThan(0).setFontColor(GOOD).setRanges(worse).build(),
    rule().whenNumberGreaterThan(0).setFontColor(BAD).setRanges(worse).build(),
    rule().whenNumberGreaterThan(0).setFontColor(GOOD).setRanges([s.getRange(`H${PROD_FIRST}:H${pTot}`)]).build(),
    rule().whenNumberLessThan(0).setFontColor(BAD).setRanges([s.getRange(`H${PROD_FIRST}:H${pTot}`)]).build(),
  ]);

  s.setColumnWidth(1, 190);
  for (let c = 2; c <= 8; c++) s.setColumnWidth(c, 104);
  s.setColumnWidth(9, 24);
  s.setColumnWidth(10, 112);
  for (let c = 11; c <= 16; c++) s.setColumnWidth(c, 88);
  s.setColumnWidth(17, 120); s.setColumnWidth(18, 190);
  s.setFrozenRows(3);

  // ---- charts
  const R1 = Math.max(pTot + 1, i0 + insights.length - 1) + 3;
  s.getRange(`A${R1 - 1}`).setValue('Trends').setFontWeight('bold').setFontColor(PINK).setFontSize(13);
  const cd = ss.getSheetByName(TAB.chart);
  const chart = (type, ranges, row, col, title, options) => {
    let b = s.newChart().setChartType(type).setPosition(row, col, 0, 0).setOption('title', title).setOption('width', 880).setOption('height', 330)
      .setOption('legend', { position: 'bottom' }).setOption('titleTextStyle', { color: INK, fontSize: 14, bold: true });
    ranges.forEach((r) => { b = b.addRange(cd.getRange(r)); });
    Object.keys(options || {}).forEach((k) => { b = b.setOption(k, options[k]); });
    s.insertChart(b.build());
  };
  const money = { format: '\u20b9#,##0' }, step = 18;
  chart(Charts.ChartType.COLUMN, ['A1:A32', 'B1:C32'], R1, 1, 'Ad spend vs revenue after fees, last 30 days', { colors: ['#b9a3ad', PINK], vAxis: money });
  chart(Charts.ChartType.COLUMN, ['S1:S15', 'T1:V15'], R1, 10, 'Profit by campaign per day, last 14 days', { colors: CAMPAIGNS.map((c) => c.color), vAxis: money });
  chart(Charts.ChartType.LINE, ['A1:A32', 'E1:E32', 'H1:H32'], R1 + step, 1, 'Real ROAS by day (above the dashed line = profit)', { colors: [PINK, MUTED], series: { 1: { lineDashStyle: [6, 4] } }, interpolateNulls: false });
  chart(Charts.ChartType.COLUMN, ['A1:A32', 'D1:D32'], R1 + step, 10, 'Profit by day, last 30 days', { colors: [GOOD], vAxis: money });
  chart(Charts.ChartType.COLUMN, ['A1:A32', 'F1:G32'], R1 + 2 * step, 1, 'Sales by day: from an ad click vs everything else', { isStacked: true, colors: [PINK, '#f3b6c8'] });
  chart(Charts.ChartType.BAR, ['J1:K6'], R1 + 2 * step, 10, 'Funnel, period picked', { colors: [PINK], legend: { position: 'none' } });
  chart(Charts.ChartType.PIE, [`M1:N${pItems.length + 1}`], R1 + 3 * step, 1, 'Sales by product, period picked', { colors: CAMPAIGNS.map((c) => c.color).concat(['#94a3b8', '#22a06b', '#0ea5e9', '#a855f7', '#ef4444', '#14b8a6', '#eab308', '#64748b', '#f97316']), pieHole: 0.45 });
  chart(Charts.ChartType.COLUMN, ['Y1:Y8', 'AA1:AA8'], R1 + 3 * step, 10, 'Average profit by weekday, last 8 weeks', { colors: [GOOD], vAxis: money, legend: { position: 'none' } });
}

/* ------------------------------------------------ checkout and maker steps */

/** Loads /api/admin/checkout (migration 0012) into "Checkout" and "Maker steps". Returns a note for the status line. */
function refreshCheckout_(ss, base, key) {
  const res = UrlFetchApp.fetch(base + '/api/admin/checkout?days=28', { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
  const co = tab_(ss, TAB.checkout, 3), st = tab_(ss, TAB.steps, 4);
  if (res.getResponseCode() !== 200) {
    const note = explain_(res);
    [co, st].forEach((t) => { t.clear(); t.getRange('A1').setValue(note).setFontColor(BAD); });
    return ' \u00b7 Checkout tab: ' + note;
  }
  const data = JSON.parse(res.getContentText());
  writeCheckout_(co, data.checkout || [], data.failures || []);
  writeSteps_(st, data.steps || []);
  return '';
}

const ENV_NAME = { inapp: 'Instagram / Facebook browser', browser: 'Chrome / Safari', unknown: 'Not known' };
const OS_NAME = { android: 'Android', ios: 'iPhone', other: 'Computer / other', unknown: '' };
const CO_COLS = ['pay_clicks', 'windows_opened', 'dismissed', 'failed', 'paid_events', 'browser_taps', 'browser_arrivals', 'checkouts', 'paid'];
/* What the Checkout tab shows of CO_COLS (by index), then "Order -> paid". */
const CO_SHOW = [0, 1, 2, 3, 5, 7, 8];
const CO_HEAD = ['Tapped pay', 'Payment window opened', 'Closed it', 'Payment failed', 'Tapped "Pay in Chrome"', 'Orders opened', 'Orders paid', 'Order \u2192 paid'];

/** Sums the rows from `since` (yyyy-MM-dd) by browser and phone, with a total line: [label, ...shown columns, order -> paid]. */
function checkoutGroups_(rows, since) {
  const groups = {}, total = CO_COLS.map(() => 0);
  rows.filter((r) => r.day >= since).forEach((r) => {
    const k = r.env + '|' + r.os;
    groups[k] = groups[k] || CO_COLS.map(() => 0);
    CO_COLS.forEach((c, i) => { groups[k][i] += Number(r[c]) || 0; total[i] += Number(r[c]) || 0; });
  });
  const order = ['inapp', 'browser', 'unknown'];
  const keys = Object.keys(groups).sort((a, b) => order.indexOf(a.split('|')[0]) - order.indexOf(b.split('|')[0]) || groups[b][7] - groups[a][7]);
  const line = (label, v) => [label].concat(CO_SHOW.map((i) => v[i]), [v[7] > 0 ? v[8] / v[7] : '']);
  // Each browser's phones, then the browser on all phones (older events carry no phone, orders always do).
  const out = [];
  order.concat(keys.map((k) => k.split('|')[0]).filter((e) => order.indexOf(e) < 0)).forEach((env) => {
    const mine = keys.filter((k) => k.split('|')[0] === env);
    if (!mine.length) return;
    const name = ENV_NAME[env] || env, sum = CO_COLS.map((c, i) => mine.reduce((t, k) => t + groups[k][i], 0));
    if (mine.length > 1) mine.forEach((k) => out.push(line('   ' + (OS_NAME[k.split('|')[1]] || 'phone not known'), groups[k])));
    out.push(line(name + (mine.length > 1 ? ' \u00b7 all phones' : ''), sum));
  });
  return out.concat([line('All', total)]);
}

/** The one-line takeaway: how much of each browser's orders get paid (last 28 days). */
function checkoutTakeaway_(rows, since) {
  const t = {};
  rows.filter((r) => r.day >= since).forEach((r) => { const v = t[r.env] || (t[r.env] = [0, 0]); v[0] += Number(r.checkouts) || 0; v[1] += Number(r.paid) || 0; });
  const rate = (e) => (t[e] && t[e][0] ? t[e][1] / t[e][0] : null), pct = (x) => Math.round(x * 100) + '%';
  const a = rate('inapp'), b = rate('browser');
  if (a === null && b === null) return 'No payment windows opened in the last 28 days yet.';
  if (a === null || b === null) return 'Last 28 days: ' + pct(a === null ? b : a) + ' of orders were paid (' + (a === null ? 'Chrome / Safari' : 'Instagram / Facebook browser') + ' only).';
  const gap = Math.round((b - a) * 100);
  return 'Last 28 days: ' + pct(a) + ' of orders in the Instagram / Facebook browser were paid, vs ' + pct(b) + ' in Chrome / Safari. '
    + (gap >= 10 ? 'The in-app browser loses ' + gap + ' points: keep "Pay in Chrome" easy to find, and send WhatsApp links rather than Instagram links where you can.'
      : gap <= -10 ? 'Chrome / Safari does worse here: check the Razorpay failure reasons below.' : 'Both browsers convert about the same.');
}

function writeCheckout_(sheet, rows, failures) {
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).breakApart();
  sheet.clear();
  sheet.setHiddenGridlines(true);
  const W = CO_HEAD.length + 1, since28 = addDays_(todayYmd_(), -28);
  sheet.getRange('A1').setValue('Checkout \u00b7 where buyers stop at payment').setFontSize(16).setFontWeight('bold').setFontColor(INK);
  sheet.getRange(2, 1, 1, W).merge().setValue(checkoutTakeaway_(rows, since28)).setWrap(true).setBackground(SOFT).setFontColor(INK).setFontWeight('bold').setVerticalAlignment('middle');
  sheet.getRange(3, 1, 1, W).merge().setValue('"Orders opened" and "Orders paid" come from our payments table (the truth). The other columns are what the page saw, so they can be a little lower.').setFontColor('#8a6b78').setFontSize(9).setWrap(true);
  sheet.setRowHeight(2, 40); sheet.setRowHeight(3, 30);
  let r = 5;
  const block = (title, since) => {
    sheet.getRange(r, 1).setValue(title).setFontWeight('bold').setFontColor(PINK).setFontSize(12);
    r++;
    sheet.getRange(r, 1, 1, W).setValues([['Browser \u00b7 phone'].concat(CO_HEAD)]);
    header_(sheet.getRange(r, 1, 1, W));
    sheet.setRowHeight(r, 36);
    const out = checkoutGroups_(rows, since);
    r++;
    sheet.getRange(r, 1, out.length, W).setValues(out).setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
    sheet.getRange(r, 2, out.length, W - 2).setNumberFormat(INT);
    sheet.getRange(r, W, out.length, 1).setNumberFormat(PCT).setFontWeight('bold');
    out.forEach((o, i) => { if (!/^ {3}/.test(o[0])) sheet.getRange(r + i, 1).setFontWeight('bold'); else sheet.getRange(r + i, 1, 1, W).setFontColor('#8a6b78'); });
    sheet.getRange(r + out.length - 1, 1, 1, W).setFontWeight('bold').setBackground(SOFT);
    r += out.length + 1;
  };
  block('Last 7 days', addDays_(todayYmd_(), -7));
  block('Last 28 days', since28);

  sheet.getRange(r, 1).setValue('Why payments fail (last 28 days, Razorpay\u2019s reason)').setFontWeight('bold').setFontColor(PINK).setFontSize(12);
  r++;
  sheet.getRange(r, 1, 1, 4).setValues([['Reason', 'Instagram / Facebook browser', 'Chrome / Safari', 'All']]);
  header_(sheet.getRange(r, 1, 1, 4));
  r++;
  const byCode = {};
  failures.forEach((f) => { const v = byCode[f.code] || (byCode[f.code] = [0, 0, 0]); const n = Number(f.failures) || 0; if (f.env === 'inapp') v[0] += n; else if (f.env === 'browser') v[1] += n; v[2] += n; });
  const codes = Object.keys(byCode).sort((a, b) => byCode[b][2] - byCode[a][2]).map((c) => [c.replace(/_/g, ' ').toLowerCase()].concat(byCode[c]));
  if (codes.length) sheet.getRange(r, 1, codes.length, 4).setValues(codes).setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
  else sheet.getRange(r, 1).setValue('No failed payments recorded. \u{1f389}').setFontColor('#8a6b78');

  sheet.setColumnWidth(1, 260);
  for (let c = 2; c <= W; c++) sheet.setColumnWidth(c, 112);
  sheet.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().setGradientMinpointWithValue(BAD_BG, SpreadsheetApp.InterpolationType.NUMBER, '0.3')
      .setGradientMaxpointWithValue(GOOD_BG, SpreadsheetApp.InterpolationType.NUMBER, '0.8').setRanges([sheet.getRange(1, W, r, 1)]).build(),
  ]);
}

const STEP_ORDER = ['opened', 'name', 'words', 'words:ready_made', 'photo', 'voice', 'music', 'w_names', 'w_families', 'w_date', 'w_venue', 'w_function', 'w_words', 'w_music', 'w_song', 'l_photo', 'l_name', 'l_note', 'l_words', 'n_name', 'n_photo', 'n_promise', 'n_note', 'pressed_create', 'created'];
const STEP_NAME = {
  opened: 'Opened the maker', name: 'Typed a name', words: 'Wrote or changed words', 'words:ready_made': 'Picked ready-made words', photo: 'Added a photo',
  voice: 'Added a voice note', music: 'Added music', w_names: 'Wedding: the couple', w_families: 'Wedding: family names', w_date: 'Wedding: the date',
  w_venue: 'Wedding: venue or time', w_function: 'Wedding: functions', w_words: 'Wedding: the words', w_music: 'Wedding: music', w_song: 'Wedding: uploaded a song',
  l_photo: 'I love you: added a photo', l_name: 'I love you: typed a name', l_note: 'I love you: picked or wrote a note', l_words: 'I love you: wrote words',
  n_name: 'New Year: typed a name', n_photo: 'New Year: added a photo', n_promise: 'New Year: changed a promise', n_note: 'New Year: wrote a note',
  pressed_create: 'Pressed Create', created: 'Created (reached the price)',
};

function writeSteps_(sheet, steps) {
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).breakApart();
  sheet.clear();
  sheet.setHiddenGridlines(true);
  sheet.getRange('A1').setValue('Maker \u00b7 where people leave (last 28 days)').setFontSize(16).setFontWeight('bold').setFontColor(INK);
  const by = {}, opened = {};
  steps.forEach((x) => { const n = Number(x.sessions) || 0; (by[x.step] = by[x.step] || {})[x.occasion] = ((by[x.step] || {})[x.occasion] || 0) + n; if (x.step === 'opened') opened[x.occasion] = (opened[x.occasion] || 0) + n; });
  // gifts opened by fewer than 10 people go into "Other", so every column means something
  const big = Object.keys(opened).filter((g) => opened[g] >= 10).sort((a, b) => opened[b] - opened[a]);
  const small = Object.keys(by).reduce((s, k) => s.concat(Object.keys(by[k])), []).filter((g, i, a) => a.indexOf(g) === i && big.indexOf(g) < 0);
  const cols = big.concat(small.length ? ['__other'] : []);
  const count = (step, g) => (g === '__other' ? small.reduce((t, x) => t + ((by[step] || {})[x] || 0), 0) : (by[step] || {})[g] || 0);
  if (!cols.length) { sheet.getRange('A3').setValue('No maker activity recorded yet.').setFontColor('#8a6b78'); return; }
  const name = (g) => (g === '__other' ? 'Other' : PRODUCT_NAME[g] || g);
  const normal = STEP_ORDER.filter((k) => k !== 'opened' && by[k]), stopped = Object.keys(by).filter((k) => STEP_ORDER.indexOf(k) < 0).sort();
  const label = (k) => STEP_NAME[k] || k.replace(/^blocked:/, 'Missing ').replace(/^failed:/, 'Error: ').replace(/_/g, ' ');
  const share = (k, g) => { const o = count('opened', g), n = count(k, g); return o && n ? n / o : ''; };
  // the biggest fall between two steps in a row, for each gift
  const drop = (g) => {
    let worst = null, prev = ['opened', 1];
    normal.forEach((k) => { const v = share(k, g); if (v === '') return; const d = prev[1] - v; if (!worst || d > worst[2]) worst = [prev[0], k, d]; prev = [k, v]; });
    return worst && worst[2] > 0 ? label(worst[0]) + ' \u2192 ' + label(worst[1]) + ' (\u2212' + Math.round(worst[2] * 100) + ' pts)' : '';
  };
  const W = cols.length + 1;
  sheet.getRange(2, 1, 1, W).merge().setValue('Biggest drop: ' + cols.slice(0, 3).map((g) => name(g) + ': ' + (drop(g) || 'none')).join(' \u00b7 '))
    .setWrap(true).setBackground(SOFT).setFontColor(INK).setFontWeight('bold').setVerticalAlignment('middle');
  sheet.getRange(3, 1, 1, W).merge().setValue('Share of the people who opened each maker who reached a step (sessions). Steps were added on 21 Nov 2026. "Stopped" rows: pressed Create and were stopped (what was missing) or hit an error.')
    .setFontColor('#8a6b78').setFontSize(9).setWrap(true);
  sheet.setRowHeight(2, 40); sheet.setRowHeight(3, 30);
  sheet.getRange(5, 1, 1, W).setValues([['Step'].concat(cols.map(name))]);
  header_(sheet.getRange(5, 1, 1, W));
  sheet.getRange(6, 1, 1, W).setValues([['People who opened the maker'].concat(cols.map((g) => count('opened', g)))]).setNumberFormat(INT).setFontWeight('bold').setBackground(SOFT);
  const body = normal.map((k) => [label(k)].concat(cols.map((g) => share(k, g))));
  let r = 7;
  if (body.length) { sheet.getRange(r, 1, body.length, W).setValues(body); sheet.getRange(r, 2, body.length, W - 1).setNumberFormat(PCT); r += body.length; }
  const pctRange = sheet.getRange(7, 2, Math.max(1, body.length), W - 1);
  sheet.getRange(r, 1, 1, W).setValues([['Biggest drop'].concat(cols.map(drop))]).setWrap(true).setFontSize(9).setFontColor(BAD).setVerticalAlignment('top');
  sheet.getRange(r, 1).setFontColor(INK).setFontWeight('bold').setFontSize(10);
  sheet.setRowHeight(r, 44);
  r += 2;
  if (stopped.length) {
    sheet.getRange(r, 1, 1, W).setValues([['Stopped at Create (share of people who opened)'].concat(cols.map(name))]);
    header_(sheet.getRange(r, 1, 1, W));
    const st = stopped.map((k) => [label(k)].concat(cols.map((g) => share(k, g))));
    sheet.getRange(r + 1, 1, st.length, W).setValues(st);
    sheet.getRange(r + 1, 2, st.length, W - 1).setNumberFormat('0.0%').setFontColor(BAD);
  }
  sheet.getRange(6, 1, r + stopped.length - 5, W).setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
  sheet.setFrozenRows(5);
  sheet.setColumnWidth(1, 280);
  for (let c = 2; c <= W; c++) sheet.setColumnWidth(c, 130);
  sheet.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().setGradientMinpointWithValue('#ffffff', SpreadsheetApp.InterpolationType.NUMBER, '0')
      .setGradientMaxpointWithValue('#f7b6cb', SpreadsheetApp.InterpolationType.NUMBER, '1').setRanges([pctRange]).build(),
  ]);
}
