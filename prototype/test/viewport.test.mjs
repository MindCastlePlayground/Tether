import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { viewportJpeg } from '../extension/viewport-image.js';
import { Viewport } from '../dist/viewport.js';
import { Broker } from '../dist/broker.js';
import { Views } from '../dist/views.js';
import { Finder } from '../dist/locator.js';

const p = { sessionId:'s', pageId:'p' };
test('viewport controls reuse aliases without changing text deltas or observations', () => {
  const v = new Views(), ref = 't' + 'a'.repeat(32) + 'e7';
  const text = { tree:'- button [ref=' + ref + ']', url:'https://a.test/' };
  const baseline = v.finish('snapshot',v.prepare('snapshot',p),text);
  for (const view of ['layout','vision']) {
    const args = v.prepare('snapshot',{...p,view});
    assert.deepEqual(args,{...p,view});
    Broker.validate('snapshot',args);
    const {controls} = v.finish('snapshot',args,{controls:[{ref}]});
    assert.ok(baseline.tree.includes(controls[0].ref));
    assert.equal(v.prepare('click',{...p,ref:controls[0].ref}).ref,ref);
    assert.throws(()=>v.prepare('click',{...p,pageId:'other',ref:controls[0].ref}),/ref_stale/);
    if (view === 'layout') Broker.validate('snapshot',{...args,match:['First','Next']});
    else assert.throws(()=>Broker.validate('snapshot',{...args,match:'x'}),/invalid_params/);
    if (view === 'layout') Broker.validate('snapshot',{...args,maxChars:123});
    else assert.throws(()=>Broker.validate('snapshot',{...args,maxChars:123}),/invalid_params/);
    for (const extra of [{scope:'main'},{scopeRef:ref},{compact:true}])
      assert.throws(()=>Broker.validate('snapshot',{...args,...extra}),/invalid_params/);
  }
  assert.equal(v.finish('snapshot',v.prepare('snapshot',p),text).unchanged,true);
  assert.throws(()=>Broker.validate('snapshot',{view:'unknown'}),/invalid_params/);
  assert.throws(()=>Broker.validate('click',{ref,observe:{view:'vision'}}),/invalid_params/);
});

test('vision and layout share real controls, exclude field values and detect viewport changes', async t => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:720,height:500},deviceScaleFactor:2});
  await page.setContent('<main><button aria-pressed="false" onclick="this.setAttribute(\'aria-pressed\',\'true\')">Choose</button><button disabled class="isSelected--a inactive">Choose</button><label>Code<input value="private-value"></label><input type="password" value="secret-value"><span style="cursor:pointer" title="Details">?</span><button hidden>Invisible</button><button style="position:absolute;top:200vh">Below</button></main>');
  const cdp = page._connection.toImpl(page).delegate._mainFrameSession._client;
  let count = 0;
  const send = (method, request) => {
    assert.equal(method,'cdp');
    assert.equal(request.method,'Page.captureScreenshot');
    assert.equal(request.expectedOrigin,'https://example.test');
    assert.equal(request.params.captureBeyondViewport,false);
    count++;
    return cdp.send(request.method,request.params);
  };
  const args = {...p,origin:'https://example.test',view:'layout'};
  const layout = await Viewport.read(page,args,send);
  assert.equal(count,0);
  assert.doesNotMatch(JSON.stringify(layout), /private-value|secret-value|Invisible|Below/);
  const buttons = layout.controls.filter(c=>c.name==='Choose');
  assert.equal(buttons.length,2);
  assert.equal(buttons[0].pressed,false);
  assert.equal(buttons[1].disabled,true);
  assert.deepEqual(buttons[1].markers,['isSelected--a']);
  assert.equal(buttons[1].selected,undefined);
  assert.ok(buttons[0].box[0]<buttons[1].box[0]);
  assert.ok(layout.controls.some(c=>c.name==='Details'));
  const resolved = await Finder.resolve(page,{ref:buttons[0].ref},'click');
  await resolved.loc.click();
  args.view = 'vision';
  const shot = await Viewport.read(page,args,send);
  assert.equal(count,1);
  assert.equal(shot.controls.find(c=>c.ref===buttons[0].ref).pressed,true);
  assert.equal(shot.image.mimeType,'image/jpeg');
  const timedOut = await Viewport.read(page,args,async()=>{ throw Error('image_timeout'); });
  assert.equal(timedOut.error,'image_timeout');
  assert.equal(timedOut.sideEffect,'none');
  assert.equal(timedOut.image,undefined);
  assert.deepEqual(timedOut.controls,shot.controls);
  await assert.rejects(Viewport.read(page,args,async()=>{throw Error('policy_denied');}),/policy_denied/);
  await assert.rejects(Viewport.read(page,args,async()=>{
    await page.evaluate(()=>scrollTo(0,200));throw Error('image_timeout');
  }),/viewport_changed/);
  await page.evaluate(()=>scrollTo(0,0));
  const size = await page.evaluate(async src => {
    const img = new Image(); img.src = src; await img.decode(); return [img.width,img.height];
  },'data:image/jpeg;base64,' + shot.image.data);
  assert.deepEqual(size,[720,500]);
  await assert.rejects(Viewport.read(page,args,async (...a)=>{
    const image = await send(...a);
    await page.evaluate(()=>scrollTo(0,200));
    return image;
  }),/viewport_changed/);
  await assert.rejects(Viewport.read(page,args,async()=>({data:'/9j/'+'q'.repeat(524288)})),/payload_too_large/);
});

test('a crowded first column cannot consume the whole map before visible named controls', async t => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:980,height:640}});
  await page.setContent('<aside style="display:grid;grid-template-columns:repeat(8,30px)">' +
    Array.from({length:95},(_,i)=>'<a style="height:24px" href="#'+i+'">L'+i+'</a>').join('') +
    '</aside><main style="position:absolute;left:530px;top:180px">'+
    '<button>Right panel</button><div style="cursor:pointer">Label A</div><div style="cursor:pointer">Label B</div></main>');
  const full = await Viewport.read(page,{...p,view:'layout'},async()=>assert.fail());
  assert.equal(full.truncated,true);
  assert.equal(full.controls.length,64);
  assert.equal(full.controls.filter(x=>/Right panel|Label [AB]/.test(x.name)).length,3);
  const matched = await Viewport.read(page,{...p,view:'layout',match:['L94','Right panel']},async()=>assert.fail());
  assert.equal(matched.truncated,false);
  assert.deepEqual(matched.controls.map(x=>x.name),['Right panel','L94']);
  assert.equal(matched.controls[0].ref,full.controls.find(x=>x.name==='Right panel').ref);
  const small = await Viewport.read(page,{...p,view:'layout',maxChars:230},async()=>assert.fail());
  assert.ok(small.controls.length > 0 && small.truncated);
  assert.ok(JSON.stringify(small.controls).length <= 230);
  assert.ok(small.controls.every(x=>full.controls.some(o=>o.ref===x.ref)));
});

test('native surface encoding keeps scrolled control positions at high DPI and bounds the JPEG', async t => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1500,height:660},deviceScaleFactor:2});
  await page.setContent('<!doctype html><style>body{margin:0;height:3000px;background:#fff}' +
    'button{position:absolute;top:1240px;right:4px;background:#04f;width:84px;height:52px;border:0}</style>' +
    '<button aria-label="Sample"></button>');
  await page.addScriptTag({content:'globalThis.encodeViewport = ' + viewportJpeg.toString()});
  await page.evaluate(()=>scrollTo(0,1100));
  const cdp = await page.context().newCDPSession(page);
  const shot = await Viewport.read(page,{...p,origin:'https://example.test',view:'vision'},async (_,req)=>{
    const size=req.viewportImage;
    assert.equal(size.width,1280);
    assert.equal(size.sourceWidth,Math.round(await page.evaluate(()=>visualViewport.width*devicePixelRatio)));
    assert.equal(size.sourceHeight,1320);
    const {data} = await cdp.send('Page.captureScreenshot',{
      format:'jpeg',quality:85,fromSurface:true,captureBeyondViewport:false
    });
    const jpeg=await page.evaluate(async ({data,size})=>{
      try { await globalThis.encodeViewport(data,size,1); throw Error('limit ignored'); }
      catch (error) { if (error.message!=='payload_too_large') throw error; }
      return globalThis.encodeViewport(data,size,512*1024);
    },{data,size});
    return {data:jpeg};
  });
  assert.equal(shot.viewport.pageY,1100);
  assert.equal(shot.raster,undefined);
  const marker=shot.controls.find(c=>c.name==='Sample');
  assert.equal(marker.box[1],140);
  const [width,height,red,green,blue]=await page.evaluate(async ({data,view,box})=>{
    const image = new Image();
    image.src='data:image/jpeg;base64,'+data;
    await image.decode();
    const canvas=new OffscreenCanvas(image.width,image.height);
    const ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0);
    const [x,y,w,h]=box;
    const rgb=ctx.getImageData((x+w/2)*image.width/view.width,(y+h/2)*image.height/view.height,1,1).data;
    return [image.width,image.height,...rgb];
  },{data:shot.image.data,view:shot.viewport,box:marker.box});
  assert.equal(width,1280);
  assert.equal(height,Math.round(shot.viewport.height*width/shot.viewport.width));
  assert.ok(red<35 && green<110 && blue>215);
  assert.equal(await page.evaluate(()=>scrollY),1100);
});
