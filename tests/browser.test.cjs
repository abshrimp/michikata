// Real browser regression test with simulated visualViewport (not a real iOS keyboard).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const fixture = {prefs:['大阪府','京都府','兵庫県'],rows:[
  ['1','大阪市','おおさかし',0,34.69,135.50,'c',''],
  ['2','京都市','きょうとし',1,35.01,135.77,'c',''],
  ['3','神戸市','こうべし',2,34.69,135.19,'c',''],
  ['4','京田辺市','きょうたなべし',1,34.81,135.77,'c',''],
  ['5','京丹後市','きょうたんごし',1,35.62,135.06,'c','']
]};
for (const [name, engine] of Object.entries({chromium,webkit})) {
  test(name+' mobile viewport and input', {timeout:60000}, async t => {
    const server=http.createServer((req,res)=>{
      const p=new URL(req.url,'http://localhost').pathname;
      if(p==='/data/places.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(fixture));}
      if(p.startsWith('/mock-tiles/')){res.setHeader('Content-Type','application/json');return res.end('{"features":[]}');}
      const filename={'/':'index.html','/app.js':'app.js','/style.css':'style.css'}[p];
      if(!filename){res.statusCode=404;return res.end();}
      res.setHeader('Content-Type',filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':'text/html; charset=utf-8');
      res.end(fs.readFileSync(path.join(root,filename)));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const browser=await engine.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:390,height:720},deviceScaleFactor:2,isMobile:true,hasTouch:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:')?route.continue():route.abort());
    await page.addInitScript(()=>{
      Math.random=()=>0.99;
      const vv=new EventTarget();
      Object.assign(vv,{width:390,height:720,offsetTop:0,scale:1});
      Object.defineProperty(window,'visualViewport',{value:vv,configurable:true});
      window.setTestViewport=(height,offsetTop=0,notify=true)=>{
        Object.assign(vv,{height,offsetTop});
        if(notify){vv.dispatchEvent(new Event('resize'));vv.dispatchEvent(new Event('scroll'));}
      };
    });
    await page.goto('http://127.0.0.1:'+server.address().port+'/?tiles=/mock-tiles/{z}/{x}/{y}');
    await page.locator('#startBtn:not([disabled])').tap();
    const q=page.locator('#q'), app=page.locator('.app');
    await page.locator('#mobileSearch').tap();
    // Delayed notification: polling must pick up new dimensions without a resize event.
    await page.evaluate(()=>window.setTestViewport(380,80,false));
    await page.waitForFunction(()=>document.querySelector('.app').classList.contains('keyboard-open')&&document.querySelector('.app').clientHeight===720);
    const inputBefore=await q.boundingBox();
    await q.fill('きょう');
    await page.locator('#sugg li').first().waitFor();
    const inputAfter=await q.boundingBox();
    assert.equal(inputBefore.y,inputAfter.y,'input must not move when suggestions appear');
    const listBox=await page.locator('#sugg').boundingBox();
    assert.ok(listBox.y>=inputAfter.y+inputAfter.height,'suggestions below input');
    assert.ok(listBox.y+listBox.height<=380,'suggestions in visible viewport');
    const before=await page.locator('#answerBtn').boundingBox();
    assert.ok(before.y+before.height<=380+1,'answer button is above keyboard without offset compensation');
    assert.equal(await app.evaluate(el=>el.getBoundingClientRect().top),0);
    assert.equal(await q.evaluate(el=>{
      for(let p=el;p;p=p.parentElement)if(getComputedStyle(p).position==='fixed')return true;
      return false;
    }),false,'no fixed-position ancestor for input');
    // Tap a candidate using the actual browser touchscreen.
    // Verify actual coordinates, not just locator-targeted clicks, on a non-first row.
    const rows=page.locator('#sugg li');
    const names=await rows.locator('b').allTextContents();
    const candidate=names.find((n,i)=>i>0&&n==='京田辺市') || names[1];
    assert.ok(candidate,'at least two candidates');
    const option=rows.filter({has:page.locator('b',{hasText:candidate})});
    const rect=await option.boundingBox();
    assert.ok(rect);
    const hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest('li')?.querySelector('b')?.textContent,{x:rect.x+rect.width/2,y:rect.y+rect.height/2});
    assert.equal(hit,candidate);
    await page.touchscreen.tap(rect.x+rect.width/2,rect.y+rect.height/2);
    assert.equal(await q.inputValue(),candidate);
    assert.equal(await page.locator('#sugg').isHidden(),true);
    // Late IME event after blur must not reopen the suggestion list.
    await page.evaluate(()=>{
      const q=document.querySelector('#q');q.value='きょうと';
      q.dispatchEvent(new Event('input',{bubbles:true}));
    });
    assert.equal(await q.inputValue(),candidate);
    assert.equal(await page.locator('#sugg').isHidden(),true);
    await page.evaluate(()=>window.setTestViewport(720,80));
    await page.waitForFunction(()=>!document.querySelector('.app').classList.contains('keyboard-open'));
    assert.equal(await app.evaluate(el=>el.getBoundingClientRect().top),0);
    await page.locator('#answerBtn').tap();
    await page.waitForFunction(()=>document.querySelector('#leftText').textContent==='5');
    assert.equal(await page.locator('#guesses li').count(),1);
    assert.ok((await page.locator('#guesses li').first().innerText()).includes(candidate));
    // Answer directly while keyboard is open: one tap, exactly one attempt.
    await page.locator('#mobileSearch').tap();
    await page.evaluate(()=>window.setTestViewport(390,60));
    await q.fill('こうべ');
    await page.locator('#sugg li').first().waitFor();
    await page.locator('#answerBtn').tap();
    await page.waitForFunction(()=>document.querySelector('#leftText').textContent==='4');
    assert.equal(await page.locator('#guesses li').count(),2);
    await page.evaluate(()=>window.setTestViewport(720,0));
    await page.waitForFunction(()=>!document.querySelector('.app').classList.contains('keyboard-open'));
    assert.deepEqual(errors,[]);
  });
}
