{
'use strict';

/* ---------- 設定 ---------- */
const params = new URLSearchParams(location.search);
const TILE_URL = params.get('tiles') || 'https://cyberjapandata.gsi.go.jp/xyz/experimental_rdcl/{z}/{x}/{y}.geojson';
const DATA_URL = params.get('data') || 'data/places.json';
const Z = 16;                         // 道路中心線タイルのズーム
const LEVELS = [1.2, 2.0, 3.2, 5.0, 7.0, 10.0, 14.0];  // 表示範囲（km）。範囲を広げるたびに次へ
const TRIES = 6;
const MODES = {
  easy:    { label: 'かんたん',   pool: (c) => c.kind === 'p', hints: true,  ph: '都道府県名を入力', unit: '都道府県庁' },
  normal:  { label: 'ふつう',     pool: (c) => c.kind === 'c', hints: true,  ph: '市・東京23区の名前を入力', unit: '市と東京23区' },
  hard:    { label: 'むずかしい', pool: (c) => c.kind !== 'p', hints: true,  ph: '市区町村名を入力', unit: '市区町村' },
  extreme: { label: '激ムズ',     pool: (c) => c.kind !== 'p', hints: false, ph: '市区町村名を入力', unit: '市区町村' }
};
const DIRS = ['北','北北東','北東','東北東','東','東南東','南東','南南東','南','南南西','南西','西南西','西','西北西','北西','北北西'];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => n.toLocaleString('ja-JP');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 容量超過などは無視 */ } }
};

/* ---------- 自治体データ ---------- */
let CITIES = [];
const toHira = (s) => s.normalize('NFKC').replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/\s+/g, '');

async function loadData() {
  try {
    const res = await fetch(DATA_URL);
    if (!res.ok) throw new Error(res.status);
    const d = await res.json();
    CITIES = d.rows.map(([code, name, kana, p, lat, lon, kind, building]) => ({
      id: code, name, kana: toHira(kana), lat, lon, kind,
      pref: kind === 'p' ? building : d.prefs[p]    // 都道府県は「〇〇県庁」を添え書きに
    }));
  } catch (e) {
    $('dataMsgText').textContent = '自治体データ（data/places.json）を読み込めませんでした。index.html と同じ階層に data フォルダごと置いて、サーバー経由で開いてください。';
    $('dataMsg').hidden = false;
    return;
  }
  for (const k in MODES) document.querySelector(`[data-count="${k}"]`).textContent = fmt(CITIES.filter(MODES[k].pool).length) + ' 件';
  $('startBtn').disabled = false;
  if (!game) preview();
}

/* ---------- 地図（タイル取得と描画） ---------- */
const cv = $('cv'), ctx = cv.getContext('2d');
const tiles = new Map();   // key -> {state:'load'|'ok'|'fail', lines:{local,pref,nat,hwy}}
const queue = [];
let active = 0, view = null, drawPending = false, tileRevision = 0, lastDrawKey = '';

const lon2px = (lon) => (lon + 180) / 360 * 256 * 2 ** Z;
const lat2px = (lat) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 256 * 2 ** Z; };
const mPerPx = (lat) => 40075016.686 * Math.cos(lat * Math.PI / 180) / (256 * 2 ** Z);

function classify(p) {
  // 道路分類（rdCtg）を優先し、無ければ属性値全体から判定する
  const c = String(p.rdCtg || p.rdctg || Object.values(p).filter((v) => typeof v === 'string').join(' '));
  if (c.includes('高速')) return 'hwy';
  if (c.includes('国道')) return 'nat';
  if (c.includes('都道府県道') || c.includes('県道')) return 'pref';
  return 'local';
}
function parseTile(json) {
  const lines = { local: [], pref: [], nat: [], hwy: [] };
  for (const f of json.features || []) {
    const g = f.geometry; if (!g) continue;
    const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    const cls = classify(f.properties || {});
    for (const pts of parts) {
      const a = new Float64Array(pts.length * 2);
      pts.forEach((p, i) => { a[i * 2] = lon2px(p[0]); a[i * 2 + 1] = lat2px(p[1]); });
      lines[cls].push(a);
    }
  }
  return lines;
}
function want(x, y) {
  const key = x + '/' + y;
  if (tiles.has(key)) return tiles.get(key);
  const t = { state: 'load', lines: null };
  tiles.set(key, t);
  queue.push({ key, x, y, t });
  pump();
  return t;
}
function pump() {
  while (active < 8 && queue.length) {
    const job = queue.shift();
    active++;
    fetch(TILE_URL.replace('{z}', Z).replace('{x}', job.x).replace('{y}', job.y))
      .then((r) => r.status === 404 ? { features: [] } : r.ok ? r.json() : Promise.reject(r.status))
      .then((j) => { job.t.lines = parseTile(j); job.t.state = 'ok'; })
      .catch(() => { job.t.state = 'fail'; })
      .finally(() => { active--; tileRevision++; pump(); schedule(); });
  }
}

const app = document.querySelector('.app');
const queryInput = $('q');
const touchInput = matchMedia('(any-pointer: coarse)');
const mobileInput = () => touchInput.matches || navigator.maxTouchPoints > 0;
// 入力欄の祖先をfixedにしない。iOSのネイティブスクロールと座標系を共有する。
document.documentElement.classList.toggle('native-mobile', mobileInput());
let viewportFrame = 0, viewportPoll = 0, viewportPollUntil = 0, inputGesture = false;
let viewportState = { width: 0, baseline: 0, compact: false, recoveredAt: null };
let blurUntil = 0, frozenMapRect = null, appliedLayout = '';
let mobileEditing = false, editorHeight = 0;
function editorLayout(state, editing, previousHeight) {
  const height = editing || state.compact ? previousHeight || state.baseline : state.height;
  return { height, available: Math.max(0, state.height - 152) };
}

// 純粋な状態遷移。Safari/WKWebViewではresize/scrollの通知順と値が一致しないことがある。
function nextViewport(state, sample, now) {
  const { width, height, layoutHeight, focused, closing } = sample;
  const rotated = Math.abs(width - state.width) > 40;
  let baseline = rotated || !state.baseline ? height : state.baseline;
  let recoveredAt = rotated ? null : state.recoveredAt;
  const threshold = Math.max(64, baseline * 0.12);
  const reduced = baseline - height > threshold || (focused && layoutHeight - height > threshold);
  // キーボードの縮小・復帰が一瞬揺れても、モードを頻繁に切り替えない。
  if (reduced) recoveredAt = null;
  else if (recoveredAt === null) recoveredAt = now;
  const recovered = recoveredAt !== null && now - recoveredAt >= 140;
  let compact = focused
    ? reduced || (state.compact && !recovered && !rotated)
    : (state.compact && (closing || (!recovered && !rotated)));
  if (!focused && !compact) baseline = height;
  if (focused && !compact && recovered && !reduced) baseline = height;
  // offsetTopはブラウザ自身のパン量。DOMを同じ量だけ移動すると座標が二重補正される。
  // 高さだけを追従し、縦位置・カーソル・ヒットテストはブラウザに任せる。
  return { width, baseline, compact, recoveredAt, height, top: 0 };
}
function syncViewport() {
  viewportFrame = 0;
  // タップ・スクロールの途中に対象が移動することを防ぐ。
  if (inputGesture) return;
  const vv = window.visualViewport;
  if (vv && Math.abs(vv.scale - 1) > 0.02) return;
  const width = Math.round(vv ? vv.width : document.documentElement.clientWidth);
  const height = Math.round(vv ? vv.height : window.innerHeight);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return;
  const now = performance.now();
  const focused = document.activeElement === queryInput;
  const state = nextViewport(viewportState, {
    width, height, layoutHeight: Math.max(height, document.documentElement.clientHeight),
    focused, closing: now < blurUntil
  }, now);
  const mobile = mobileInput();
  const rotated = Math.abs(width - viewportState.width) > 40;
  if (!mobile && state.compact && (!viewportState.compact || rotated)) {
    frozenMapRect = null;
    frozenMapRect = visibleRect();
  }
  if (!mobileEditing && !state.compact) frozenMapRect = null;
  viewportState = state;
  if (mobile && rotated) editorHeight = state.baseline;
  const layout = mobile ? editorLayout(state, mobileEditing, editorHeight) : {height, available: 0};
  if (mobile) editorHeight = layout.height;
  const mapHeight = mobile ? layout.height : state.compact ? Math.max(height, state.baseline) : height;
  const key = [layout.height, mapHeight, state.compact, layout.available].join('/');
  if (key !== appliedLayout) {
    appliedLayout = key;
    app.style.setProperty('--app-height', layout.height + 'px');
    app.style.setProperty('--map-height', mapHeight + 'px');
    app.style.setProperty('--editor-available', layout.available + 'px');
    app.classList.toggle('keyboard-open', state.compact);
    schedule();
  }
  if (!mobileEditing && !focused && !state.compact && (window.scrollX || window.scrollY)) window.scrollTo(0, 0);
}
function requestViewport() {
  if (!viewportFrame) viewportFrame = requestAnimationFrame(syncViewport);
}
function settleViewport(ms = 800) {
  viewportPollUntil = Math.max(viewportPollUntil, performance.now() + ms);
  requestViewport();
  if (viewportPoll) return;
  viewportPoll = setInterval(() => {
    requestViewport();
    if (performance.now() >= viewportPollUntil) {
      clearInterval(viewportPoll); viewportPoll = 0;
    }
  }, 40);
}
function beginInput() {
  blurUntil = 0;
  settleViewport();
}
function endInput() {
  blurUntil = performance.now() + 320;
  settleViewport();
}
function visibleRect() {
  const w = cv.clientWidth, h = cv.clientHeight;
  if (frozenMapRect) return frozenMapRect;
  const sheet = $('sheet').getBoundingClientRect(), bounds = app.getBoundingClientRect();
  if (w >= 900) {
    const right = sheet.right - bounds.left;
    return { x: right, y: 60, w: Math.max(1, w - right), h: Math.max(1, h - 60) };
  }
  return { x: 0, y: 56, w, h: Math.max(1, sheet.top - bounds.top - 56) };
}
function setView(lat, lon, km) { view = { lat, lon, km }; schedule(); }
function schedule() { if (!drawPending) { drawPending = true; requestAnimationFrame(draw); } }

function draw() {
  drawPending = false;
  // キャンバスの実際の表示サイズで描く（iOSのキーボード開閉で innerHeight だけが変わっても縦横比が崩れないように）
  const dpr = Math.min(devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (!view || !W || !H) return;
  const vr = visibleRect();
  const key = [W, H, dpr, vr.x, vr.y, vr.w, vr.h, view.lat, view.lon, view.km,
    game ? game.mode : mode, tileRevision, $('reveal').hidden].join('/');
  if (key === lastDrawKey) return;
  lastDrawKey = key;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const cx = vr.x + vr.w / 2, cy = vr.y + vr.h / 2;
  const side = Math.min(vr.w, vr.h) * 0.92;                     // 表示範囲 km がこの幅に収まる
  const pxPerM = side / (view.km * 1000);
  const s = pxPerM * mPerPx(view.lat);                         // タイル座標 → 画面
  const gx = lon2px(view.lon), gy = lat2px(view.lat);
  const reach = Math.max(W, H) / s * 0.62;                     // 取得するのは中心から一定範囲だけ
  const r0 = Math.min(reach, side * (view.km > 10 ? 0.55 : view.km > 5 ? 0.62 : 0.8) / s);   // 広い範囲ほど取得半径を絞る
  const tx0 = Math.floor((gx - r0) / 256), tx1 = Math.floor((gx + r0) / 256);
  const ty0 = Math.floor((gy - r0) / 256), ty1 = Math.floor((gy + r0) / 256);
  let total = 0, done = 0, failed = 0;
  const ready = [];
  // 円の内側のタイルだけを、中心に近い順に取得する
  const need = [];
  for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++) {
    const d = Math.hypot((x + 0.5) * 256 - gx, (y + 0.5) * 256 - gy);
    if (d <= r0 + 182) need.push([d, x, y]);
  }
  need.sort((a, b) => a[0] - b[0]);
  const keys = new Set(need.map(([, x, y]) => x + '/' + y));
  for (let i = queue.length - 1; i >= 0; i--) {                // 見なくなった範囲の待ち行列は捨てる
    if (!keys.has(queue[i].key)) { tiles.delete(queue[i].key); queue.splice(i, 1); }
  }
  for (const [, x, y] of need) {
    const t = want(x, y); total++;
    if (t.state === 'ok') { done++; ready.push(t); } else if (t.state === 'fail') failed++;
  }
  const zoomK = Math.pow(LEVELS[0] / view.km, 0.45);
  const mono = (game ? game.mode : mode) === 'extreme';            // 激ムズは色分けなし、太さだけで道の格を表す
  const STY = mono
    ? { local: ['#2A3340', 1.0, 0.62], pref: ['#2A3340', 1.8, 0.85], nat: ['#2A3340', 2.4, 0.92], hwy: ['#2A3340', 3.0, 1] }
    : { local: ['#2A3340', 1.0, 0.62], pref: ['#2A3340', 2.1, 0.95], nat: ['#2459B8', 3.0, 1], hwy: ['#1F7A52', 3.8, 1] };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const cls of ['local', 'pref', 'nat', 'hwy']) {
    const [col, w, a] = STY[cls];
    ctx.strokeStyle = col; ctx.globalAlpha = a; ctx.lineWidth = Math.max(0.6, w * zoomK);
    ctx.beginPath();
    for (const t of ready) for (const arr of t.lines[cls]) {
      ctx.moveTo(cx + (arr[0] - gx) * s, cy + (arr[1] - gy) * s);
      for (let i = 2; i < arr.length; i += 2) ctx.lineTo(cx + (arr[i] - gx) * s, cy + (arr[i + 1] - gy) * s);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // 取得範囲の端を柔らかく消す
  const R = r0 * s;
  const g = ctx.createRadialGradient(cx, cy, R * 0.72, cx, cy, R);
  g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'source-over';

  // 縮尺バー
  const target = 90 / pxPerM, nice = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];
  const m = nice.reduce((b, n) => (Math.abs(n - target) < Math.abs(b - target) ? n : b));
  $('scaleBar').style.width = Math.round(m * pxPerM) + 'px';
  $('scaleText').textContent = m >= 1000 ? (m / 1000) + ' km' : m + ' m';
  // 読み込み表示
  const busy = done + failed < total;
  $('loading').hidden = !busy && !(failed && !done);
  $('loadingText').textContent = busy ? `道路を読み込み中 ${done}/${total}` : '道路データを取得できませんでした';
  // 正解ピン
  const pin = $('reveal');
  if (!pin.hidden) { pin.style.left = cx + 'px'; pin.style.top = cy + 'px'; }
}
addEventListener('resize', () => settleViewport());
addEventListener('orientationchange', () => settleViewport(1200));
addEventListener('pageshow', () => settleViewport());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) settleViewport();
});
new ResizeObserver(schedule).observe(cv);
if (window.visualViewport) {
  visualViewport.addEventListener('resize', () => settleViewport(300));
  visualViewport.addEventListener('scroll', () => settleViewport(300));
}
queryInput.addEventListener('focus', beginInput);
queryInput.addEventListener('blur', endInput);
syncViewport();
new ResizeObserver(() => {
  document.querySelector('.app').style.setProperty('--sheet-h', $('sheet').offsetHeight + 'px');
  schedule();
}).observe($('sheet'));

/* ---------- ゲーム ---------- */
let game = null, mode = MODES[store.get('michikata.mode')] ? store.get('michikata.mode') : 'normal';
const sugg = { items: [], idx: 0 };
let picked = null;   // 候補から選んで回答欄に入っている市区町村

function pickPool() { return CITIES.filter(MODES[mode].pool); }
function preview() {
  const list = pickPool();
  const c = list[Math.floor(Math.random() * list.length)];
  setView(c.lat, c.lon, LEVELS[1]);
}
function show(pane) { for (const p of ['paneStart', 'panePlay', 'paneRound']) $(p).hidden = p !== pane; }

let streak = 0;   // 連続正解数。タイトルに戻っても保持し、モードを変えたら0に戻す
function shuffled(list) {
  const l = list.slice();
  for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
  return l;
}
function startGame() {
  const list = shuffled(pickPool());
  game = { answers: list, i: 0, n: 1, mode, M: MODES[mode], pool: new Set(list) };   // 1問ずつ、全部出るまで同じ街は出さない
  startRound();
}
function startRound() {
  const a = game.answers[game.i];
  game.r = { answer: a, guesses: [], level: 0, done: false };
  $('reveal').hidden = true;
  setView(a.lat, a.lon, LEVELS[0]);
  show('panePlay');
  settledValue = ''; queryInput.value = ''; queryInput.placeholder = game.M.ph; unpick(); closeSugg();
  updateMobileTrigger();
  renderPlay();
  if (!mobileInput() && matchMedia('(hover:hover)').matches) queryInput.focus({ preventScroll: true });
}
function bearing(a, b) {
  const r = Math.PI / 180, y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
function distKm(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function guessRow(g) {
  if (g.ok) return `<li><div class="g-name"><b>${esc(g.c.name)}</b><span>${esc(g.c.pref)}</span></div><span class="g-km">正解</span><span class="g-dir g-ok"><svg class="ic"><use href="#i-check"/></svg></span></li>`;
  if (!game.M.hints) return `<li><div class="g-name"><b>${esc(g.c.name)}</b><span>${esc(g.c.pref)}</span></div><span class="g-none">はずれ</span><span class="g-dir" style="color:var(--red)"><svg class="ic" role="img" aria-label="不正解"><use href="#i-x"/></svg></span></li>`;
  const km = g.km < 10 ? g.km.toFixed(1) : fmt(Math.round(g.km));
  return `<li><div class="g-name"><b>${esc(g.c.name)}</b><span>${esc(g.c.pref)}</span></div><span class="g-km num">${km}<small>km</small></span><span class="g-dir" title="${DIRS[Math.round(g.deg / 22.5) % 16]}"><svg class="ic" role="img" aria-label="${DIRS[Math.round(g.deg / 22.5) % 16]}" style="transform:rotate(${g.deg.toFixed(0)}deg)"><use href="#i-arrow"/></svg></span></li>`;
}
function renderHeader() {
  $('roundText').innerHTML = game ? `${game.M.label}・<b>${game.n}</b>問目` : '';
  $('scoreText').textContent = fmt(streak);
}
const triesLeft = (r) => TRIES - r.guesses.length;
function renderPlay() {
  const r = game.r;
  $('guesses').innerHTML = r.guesses.map(guessRow).join('');
  const left = triesLeft(r);
  $('leftText').textContent = left;
  const canExpand = r.level < LEVELS.length - 1;
  $('expandBtn').disabled = !canExpand;
  $('expandCost').textContent = r.level >= LEVELS.length - 1 ? '最大' : r.level ? `${r.level}/${LEVELS.length - 1}` : '';
  renderHeader();
}
function submitGuess(c) {
  const r = game.r;
  if (r.done || !c || r.guesses.some((g) => g.c === c)) return;
  const ok = c === r.answer;
  r.guesses.push({ c, ok, km: distKm(c, r.answer), deg: bearing(c, r.answer) });
  settleInput('');
  unpick(); closeSugg();
  if (ok || triesLeft(r) <= 0) endRound(ok); else renderPlay();
}
function endRound(ok) {
  const r = game.r; r.done = true;
  streak = ok ? streak + 1 : 0;
  $('roundIcon').querySelector('use').setAttribute('href', ok ? '#i-check' : '#i-x');
  document.querySelector('.answer').className = 'answer ' + (ok ? 'ok' : 'ng');
  $('roundVerdict').textContent = ok ? `${r.guesses.length}回目で正解${r.level ? `（範囲${r.level}回）` : ''}` : '正解は';
  $('ansCity').textContent = r.answer.name; $('ansPref').textContent = r.answer.pref;
  $('ansMap').href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(r.answer.kind === 'p' ? r.answer.name : r.answer.pref + r.answer.name);
  $('roundPts').innerHTML = ok && streak > 1 ? `<small>連続</small>${fmt(streak)}` : '';
  $('roundGuesses').innerHTML = r.guesses.filter((g) => !g.ok).map(guessRow).join('');
  const where = r.answer.kind === 'p' ? r.answer.name : `${r.answer.name}（${r.answer.pref}）`;
  const wide = r.level ? `（範囲拡大${r.level}回）` : '';
  setX('roundX', ok ? `ミチカタの${game.M.label}モードで、${where}を${r.guesses.length}回で当てました${wide}`
                    : `ミチカタの${game.M.label}モードで、${where}を当てられませんでした${wide}`);
  if (ok) confetti();
  $('reveal').hidden = false;
  setView(r.answer.lat, r.answer.lon, LEVELS[Math.max(r.level, 1)]);
  show('paneRound');
  renderHeader();
  if (!mobileInput()) $('nextBtn').focus({ preventScroll: true });
}
function next() {
  game.i++; game.n++;
  if (game.i >= game.answers.length) {             // 全部出し切ったら並べ直す（直前の街は先頭にしない）
    const last = game.answers[game.answers.length - 1];
    game.answers = shuffled(game.answers);
    if (game.answers.length > 1 && game.answers[0] === last) game.answers.push(game.answers.shift());
    game.i = 0;
  }
  startRound();
}
const pageUrl = () => document.querySelector('link[rel=canonical]')?.href || (location.origin + location.pathname);
function setX(id, text) {
  $(id).href = 'https://x.com/intent/post?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(pageUrl()) + '&hashtags=' + encodeURIComponent('ミチカタ');
}


/* ---------- 正解のときの紙吹雪（道路の切れ端が舞う） ---------- */
function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const fx = $('fx'), g = fx.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2), W = fx.clientWidth, H = fx.clientHeight;
  fx.width = W * dpr; fx.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const COLORS = ['#1F7A52', '#2459B8', '#2A3340', '#C2561A', '#B4361C', '#4FD39A', '#6FA0FF'];
  // 画面の左右と中央の3か所から打ち上げて、画面全体に散らす
  const oy = Math.min(H * 0.62, $('sheet').getBoundingClientRect().top);
  const spots = [[0, oy, -1.05], [W / 2, oy, -1.5708], [W, oy, -2.09]];   // [x, y, 中心の角度]
  const scale = Math.max(1, Math.min(W, 1400) / 600);
  const parts = Array.from({ length: 200 }, (_, i) => {
    const [sx, sy, base] = spots[i % 3];
    const a = base + (Math.random() - 0.5) * (i % 3 === 1 ? 2.4 : 1.1), v = (9 + Math.random() * 11) * scale;
    return { x: sx + (Math.random() - 0.5) * 40, y: sy, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      len: 8 + Math.random() * 16, w: 2 + Math.random() * 2.5, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.35,
      bend: (Math.random() - 0.5) * 10, col: COLORS[i % COLORS.length] };
  });
  const t0 = performance.now();
  (function step(t) {
    const life = (t - t0) / 2400;
    g.clearRect(0, 0, W, H);
    if (life >= 1) return;
    g.globalAlpha = life > 0.7 ? (1 - life) / 0.3 : 1;
    g.lineCap = 'round';
    for (const p of parts) {
      p.vy += 0.3 * scale; p.vx *= 0.982; p.vy *= 0.982; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      const c = Math.cos(p.rot), s = Math.sin(p.rot), h = p.len / 2;
      g.strokeStyle = p.col; g.lineWidth = p.w;
      g.beginPath();
      g.moveTo(p.x - c * h, p.y - s * h);
      g.quadraticCurveTo(p.x - s * p.bend, p.y + c * p.bend, p.x + c * h, p.y + s * h);   // 少し曲がった道の切れ端
      g.stroke();
    }
    requestAnimationFrame(step);
  })(t0);
}

/* ---------- 候補リスト ---------- */
function search(q) {
  const n = toHira(q);
  if (!n) return [];
  const used = new Set(game ? game.r.guesses.map((g) => g.c) : []);
  const hits = [];
  for (const c of CITIES) {
    if (used.has(c) || (game && !game.pool.has(c))) continue;
    let rank = -1;
    if (c.name.startsWith(n) || c.kana.startsWith(n)) rank = 0;
    else if ((c.pref + c.name).startsWith(n) || c.pref.startsWith(n)) rank = 1;
    else if (c.name.includes(n)) rank = 2;
    if (rank >= 0) hits.push([rank + (c.kind === 'c' ? 0 : 0.5), c.name.length, c]);
  }
  return hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 7).map((h) => h[2]);
}
function renderSugg() {
  const ul = $('sugg'), q = $('q').value.trim();
  if (!q) { closeSugg(); return; }
  sugg.items = search(q); sugg.idx = 0;
  ul.innerHTML = sugg.items.length
    ? sugg.items.map((c, i) => `<li role="option" id="s${i}" aria-selected="${i === 0}" data-i="${i}"><b>${esc(c.name)}</b><span>${esc(c.pref)}</span></li>`).join('')
    : '<li class="none">該当する市区町村がありません</li>';
  ul.hidden = false; $('q').setAttribute('aria-expanded', 'true');
}
function moveSugg(d) {
  if (!sugg.items.length) return;
  sugg.idx = (sugg.idx + d + sugg.items.length) % sugg.items.length;
  [...$('sugg').children].forEach((li, i) => li.setAttribute('aria-selected', i === sugg.idx));
  const list = $('sugg'), option = list.children[sugg.idx];
  const box = list.getBoundingClientRect(), item = option.getBoundingClientRect();
  if (item.top < box.top) list.scrollTop += item.top - box.top;
  else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom;
  $('q').setAttribute('aria-activedescendant', 's' + sugg.idx);
}
function closeSugg() { $('sugg').hidden = true; sugg.items = []; $('q').setAttribute('aria-expanded', 'false'); $('q').removeAttribute('aria-activedescendant'); }

// 入力中と確定済みを分け、blur後に届くIMEイベントから確定値を守る。
let composing = false, compositionEndedAt = -Infinity, settledValue = null;
function settleInput(value) {
  settledValue = value;
  if (mobileEditing) closeMobileEditor();
  else if (mobileInput() || app.classList.contains('keyboard-open')) queryInput.blur();
  composing = false;
  queryInput.value = value;
  updateMobileTrigger();
}
function pick(c) {
  settleInput(c.name);
  picked = c;
  $('pickPref').textContent = c.pref; $('pickPref').hidden = false;
  closeSugg();
  if (!mobileInput() && !app.classList.contains('keyboard-open')) {
    queryInput.focus({ preventScroll: true });
  }
}
function unpick() { picked = null; $('pickPref').hidden = true; }
function shake() { const f = $('askForm'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }

const mobileTrigger = $('mobileSearch');
function updateMobileTrigger() {
  mobileTrigger.textContent = queryInput.value || queryInput.placeholder;
  mobileTrigger.classList.toggle('placeholder', !queryInput.value);
}
function openMobileEditor() {
  if (!mobileInput() || mobileEditing || !game || game.r.done) return;
  frozenMapRect = visibleRect();
  editorHeight = app.clientHeight || viewportState.baseline || window.innerHeight;
  mobileEditing = true;
  app.classList.add('mobile-editing');
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
  queryInput.focus({preventScroll:true});
  if (queryInput.value.trim() && !picked) renderSugg();
  settleViewport();
}
function closeMobileEditor() {
  if (!mobileEditing) return;
  queryInput.blur();
  mobileEditing = false;
  app.classList.remove('mobile-editing');
  closeSugg();
  updateMobileTrigger();
  settleViewport();
}
mobileTrigger.addEventListener('click', openMobileEditor);
$('closeSearch').addEventListener('click', () => {
  settledValue = null;
  closeMobileEditor();
});
queryInput.closest('.field').addEventListener('click', e => {
  if (!mobileInput() && e.target !== queryInput) queryInput.focus({preventScroll:true});
});
updateMobileTrigger();

queryInput.addEventListener('focus', () => { settledValue = null; composing = false; });
queryInput.addEventListener('compositionstart', () => {
  if (settledValue !== null && document.activeElement !== queryInput) return;
  composing = true; settledValue = null;
});
queryInput.addEventListener('compositionend', () => {
  composing = false; compositionEndedAt = performance.now();
  if (settledValue !== null && document.activeElement !== queryInput) queryInput.value = settledValue;
});
queryInput.addEventListener('input', () => {
  if (settledValue !== null && document.activeElement !== queryInput) {
    queryInput.value = settledValue;
    return;
  }
  settledValue = null;
  unpick(); renderSugg();
});
queryInput.addEventListener('keydown', (e) => {
  if (composing || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); if ($('sugg').hidden) renderSugg(); else moveSugg(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSugg(-1); }
  else if (e.key === 'Escape') closeSugg();
  else if (e.key === 'Enter') { e.preventDefault(); answer(false); }
});

// タッチとマウスの経路を分離。タッチは指を離した瞬間に確定し、合成clickを重複処理しない。
// touchstart/moveではpreventDefaultしないので、候補のネイティブスクロールを阻害しない。
function bindTap(target, resolve, activate) {
  let tap = null, suppressClickUntil = -Infinity;
  const slop = 12;
  const moved = (t, p) => Math.hypot(p.clientX - t.x, p.clientY - t.y) > slop;
  function release() {
    tap = null;
    inputGesture = false;
    requestViewport();
  }
  target.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { if (tap) release(); return; }
    const action = resolve(e.target);
    if (!action) return;
    const p = e.changedTouches[0];
    tap = { id: p.identifier, x: p.clientX, y: p.clientY, action, moved: false, at: performance.now() };
    inputGesture = true;
  }, { passive: true });
  target.addEventListener('touchmove', (e) => {
    if (!tap) return;
    const p = Array.from(e.changedTouches).find(t => t.identifier === tap.id);
    if (e.touches.length > 1 || (p && moved(tap, p))) {
      tap.moved = true;
      // スクロール開始後は画面更新を再開できる。
      inputGesture = false;
      requestViewport();
    }
  }, { passive: true });
  target.addEventListener('touchcancel', () => { if (tap) release(); }, { passive: true });
  target.addEventListener('touchend', (e) => {
    if (!tap) return;
    const p = Array.from(e.changedTouches).find(t => t.identifier === tap.id);
    if (!p) return;
    const t = tap;
    suppressClickUntil = performance.now() + 700;
    const valid = !t.moved && !moved(t, p) && e.touches.length === 0 && performance.now() - t.at < 900;
    if (valid && e.cancelable) e.preventDefault();
    // アクションが終わるまではviewportの補正を保留する。
    try { if (valid) activate(t.action); } finally { release(); }
  }, { passive: false });
  target.addEventListener('mousedown', (e) => {
    if (e.button === 0 && resolve(e.target)) e.preventDefault();
  });
  target.addEventListener('click', (e) => {
    // キーボード・支援技術のclick(detail=0)は通常どおり扱う。
    if (e.detail !== 0 && (performance.now() < suppressClickUntil || e.sourceCapabilities?.firesTouchEvents)) {
      e.preventDefault(); return;
    }
    const action = resolve(e.target);
    if (action) { e.preventDefault(); activate(action); }
  });
  window.addEventListener('blur', () => { if (tap) release(); });
}
const suggestionList = $('sugg');
bindTap(suggestionList, (target) => {
  const li = target.closest('li[data-i]');
  return li && sugg.items[+li.dataset.i];
}, (city) => {
  if (!game || game.r.done || !game.pool.has(city) || game.r.guesses.some(g => g.c === city)) return;
  pick(city);
});

function answer(explicit) {
  if (!game || game.r.done) return;
  if (!explicit && (composing || performance.now() - compositionEndedAt < 100)) return;
  if (picked && queryInput.value === picked.name) { submitGuess(picked); return; }
  if (!queryInput.value.trim()) { shake(); return; }
  // IME確定によるblurが候補を変える前に、選んだ候補を取得する。
  if (suggestionList.hidden || !sugg.items.length) renderSugg();
  const c = sugg.items[sugg.idx];
  if (!c) { shake(); return; }
  if (explicit) submitGuess(c); else pick(c);
}
const answerBtn = $('answerBtn');
bindTap(answerBtn, () => true, () => answer(true));
$('askForm').addEventListener('submit', (e) => { e.preventDefault(); answer(false); });
// 操作対象の移動を避けるため、外側のpointerdownではなくclick完了後に閉じる。
document.addEventListener('click', (e) => {
  if (!$('askForm').contains(e.target) && !mobileEditing) closeSugg();
});
queryInput.addEventListener('blur', () => { composing = false; });

/* ---------- ボタン ---------- */
const LEADS = {
  easy: '出題は都道府県庁の位置です。外すと、正解までの距離と方角が出ます。',
  normal: '出題は全国の市と東京23区。外すと、正解までの距離と方角が出ます。',
  hard: '町や村も出題します。外すと、正解までの距離と方角が出ます。',
  extreme: '町や村も出題します。道路の色分けはなく、外しても距離と方角は出ません。'
};
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.mode !== mode) { streak = 0; renderHeader(); }
  mode = b.dataset.mode; store.set('michikata.mode', mode);
  document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-checked', x === b));
  $('lead').textContent = LEADS[mode];
  if (CITIES.length) preview(); else schedule();
}));
document.querySelector(`.seg button[data-mode="${mode}"]`).click();
$('startBtn').addEventListener('click', startGame);
$('expandBtn').addEventListener('click', () => {
  const r = game.r;
  if (r.done || r.level >= LEVELS.length - 1) return;
  r.level++; setView(r.answer.lat, r.answer.lon, LEVELS[r.level]); renderPlay();
});
$('nextBtn').addEventListener('click', next);
document.querySelectorAll('[data-title]').forEach((b) => b.addEventListener('click', () => {
  game = null; $('reveal').hidden = true; show('paneStart'); renderHeader(); preview();
}));
const SHARE_TEXT = 'ミチカタ｜道路の形だけで市区町村を当てるゲーム';
$('helpBtn').addEventListener('click', () => {
  setX('xShare', SHARE_TEXT);
  $('webShareLabel').textContent = '共有';
  $('help').showModal();
});
// ヘルプの開閉：閉じるときも短いアニメーションを挟む
function closeHelp() {
  const d = $('help');
  if (!d.open || d.classList.contains('closing')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { d.close(); return; }
  d.classList.add('closing');
  setTimeout(() => { d.classList.remove('closing'); d.close(); }, 160);
}
$('helpClose').addEventListener('click', closeHelp);
$('help').addEventListener('cancel', (e) => { e.preventDefault(); closeHelp(); });
$('help').addEventListener('click', (e) => { if (e.target === $('help')) closeHelp(); });   // 背景クリック
$('webShare').addEventListener('click', async () => {
  try {
    if (navigator.share) { await navigator.share({ title: 'ミチカタ', text: SHARE_TEXT, url: pageUrl() }); return; }
    await navigator.clipboard.writeText(pageUrl());
    $('webShareLabel').textContent = 'リンクをコピーしました';
  } catch (e) { if (e.name !== 'AbortError') $('webShareLabel').textContent = 'コピーできませんでした'; }
});
if (!store.get('michikata.seenHelp')) { store.set('michikata.seenHelp', '1'); }

renderHeader();
loadData();
}
