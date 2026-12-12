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
  s = next(s,{...normal,focused:true,opening:true},10); assert.equal(s.compact,false);
  s = next(s,{...normal,focused:true,height:380,offsetTop:90},220); assert.equal(s.compact,true); assert.equal(s.top,0);
  s = next(s,{...normal,height:380,offsetTop:90,closing:true},250); assert.equal(s.compact,true);
  s = next(s,{...normal,offsetTop:90,closing:true},420); assert.equal(s.compact,true);
  s = next(s,{...normal,offsetTop:90},650); assert.equal(s.compact,false); assert.equal(s.top,0);
  s = next(s,{...normal,width:720,height:360,layoutHeight:360},800); assert.equal(s.baseline,360);
});
const runTap = new Function('kind', `
  let now=0,inputGesture=false,count=0;
  const performance={now:()=>now},requestViewport=()=>{},window={addEventListener(){}};
  const events={},target={addEventListener(n,f){events[n]=f}};
  ${section('function bindTap(', 'const suggestionList =')};
  bindTap(target,()=>true,()=>count++);
  const p={identifier:1,clientX:10,clientY:10};
  const e={target:{},touches:[p],changedTouches:[p],cancelable:true,preventDefault(){}};
  events.touchstart(e);
  if(kind==='scroll')events.touchmove({...e,changedTouches:[{...p,clientY:80}]});
  if(kind==='cancel')events.touchcancel(e);
  now=100;
  events.touchend({...e,touches:[],changedTouches:[kind==='move'?{...p,clientY:90}:p]});
  if(kind==='ghost'||kind==='scroll')events.click({...e,detail:1});
  if(kind==='a11y')events.click({...e,detail:0});
  return [count,inputGesture];
`);
for (const [kind, count] of [['tap',1],['ghost',1],['scroll',0],['cancel',0],['move',0],['a11y',2]]) {
  test('gesture: '+kind, () => assert.deepEqual(runTap(kind),[count,false]));
}

test('keyboard dismissed with focus retained', () => {
  let s = next({width:390,baseline:720,compact:true,recoveredAt:null},
    {...normal,focused:true,height:720,offsetTop:90},100);
  assert.equal(s.compact,true);
  s = next(s,{...normal,focused:true,offsetTop:90},300);
  assert.equal(s.compact,false);
  assert.equal(s.top,0);
});
test('desktop focus does not enter compact mode', () => {
  const s = next({width:1200,baseline:800,compact:false,recoveredAt:0},
    {...normal,width:1200,height:800,layoutHeight:800,focused:true,mobile:false,opening:true},200);
  assert.equal(s.compact,false);
});
const runAnswer = new Function('scenario', `
  const calls=[],performance={now:()=>1000};
  const city={name:'京都市'};
  const game={r:{done:false}},queryInput={value:scenario.value??city.name};
  const suggestionList={hidden:false},sugg={items:scenario.noMatch?[]:[city],idx:0};
  const picked=scenario.picked?city:null,composing=!!scenario.composing,
    compositionEndedAt=scenario.recent?990:-Infinity;
  const submitGuess=c=>calls.push('submit:'+c.name),pick=c=>calls.push('pick:'+c.name),
    shake=()=>calls.push('shake'),renderSugg=()=>{};
  ${section('function answer(explicit)', 'const answerBtn =')};
  answer(scenario.explicit); return calls;
`);
for (const [scenario, expected] of [
  [{explicit:true,picked:true,composing:true},['submit:京都市']],
  [{explicit:true,recent:true},['submit:京都市']],
  [{explicit:false,composing:true},[]],
  [{explicit:false,recent:true},[]],
  [{explicit:false},['pick:京都市']],
  [{explicit:false,picked:true},['submit:京都市']],
  [{explicit:true,noMatch:true},['shake']],
  [{explicit:true,value:''},['shake']]
]) test('answer: '+JSON.stringify(scenario),()=>assert.deepEqual(runAnswer(scenario),expected));

test('native browser pan never translates the app', () => {
  let s = next({width:390,baseline:720,compact:false,recoveredAt:null},normal,0);
  for (const offsetTop of [0,44,88,132,-20,0]) {
    s=next(s,{...normal,focused:true,height:380,offsetTop},200);
    assert.equal(s.top,0);
    assert.equal(s.height,380);
    assert.equal(s.compact,true);
  }
});

const editorLayout = new Function(section('function editorLayout(', '// 純粋な状態遷移。')+';return editorLayout')();
test('editor keeps document height stable during keyboard open and close',()=>{
  assert.deepEqual(editorLayout({height:380,baseline:720,compact:true},true,720),{height:720,available:228});
  assert.deepEqual(editorLayout({height:400,baseline:720,compact:true},false,720),{height:720,available:248});
  assert.deepEqual(editorLayout({height:720,baseline:720,compact:false},false,720),{height:720,available:568});
});
