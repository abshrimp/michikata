const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
test('app.js parses', () => { new Function(source); });
const next = new Function(section('function nextViewport(', 'function syncViewport(') + ';return nextViewport')();
const normal = {"width":390,"height":720,"layoutHeight":720,"offsetTop":0,"focused":false,"mobile":true,"opening":false,"closing":false};
test('delayed keyboard opening, closing, stale offset and rotation', () => {
  let s = next({ width:0, baseline:0, compact:false, recoveredAt:null }, normal, 0);
  assert.equal(s.compact, false);
  s = next(s,{...normal,focused:true,opening:true},10); assert.equal(s.compact,true);
  s = next(s,{...normal,focused:true,height:380,offsetTop:90},220); assert.equal(s.top,90);
  s = next(s,{...normal,height:380,offsetTop:90,closing:true},250); assert.equal(s.compact,true);
  s = next(s,{...normal,offsetTop:90,closing:true},420); assert.equal(s.compact,true);
  s = next(s,{...normal,offsetTop:90},650); assert.equal(s.compact,false); assert.equal(s.top,0);
  s = next(s,{...normal,width:720,height:360,layoutHeight:360},800); assert.equal(s.baseline,360);
});
const runTap = function(kind
) {
let now=0,inputGesture=false,count=0;const performance={now:()=>now},requestViewport=()=>{},window={addEventListener(){}};const events={},target={addEventListener(n,f){events[n]=f}};function bindTap(target, resolve, activate) {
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
;bindTap(target,()=>true,()=>count++);const p={identifier:1,clientX:10,clientY:10},e={target:{},touches:[p],changedTouches:[p],cancelable:true,preventDefault(){}};events.touchstart(e);if(kind==="scroll"){events.touchmove({...e,changedTouches:[{...p,clientY:80}]});}if(kind==="cancel")events.touchcancel(e);now=100;events.touchend({...e,touches:[],changedTouches:[kind==="move"?{...p,clientY:90}:p]});if(kind==="ghost"||kind==="scroll")events.click({...e,detail:1});if(kind==="a11y")events.click({...e,detail:0});return [count,inputGesture];
};
for (const [kind, count] of [['tap',1],['ghost',1],['scroll',0],['cancel',0],['move',0],['a11y',2]]) {
  test('gesture: '+kind, () => assert.deepEqual(runTap(kind),[count,false]));
}
