import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { Finder, Rewrite, Snapshot } from '../dist/locator.js';
import { pointerCheck } from '../dist/pointer.js';
import { Engine } from '../dist/engine.js';
import { Broker } from '../dist/broker.js';
import { Refs } from '../dist/refs.js';
import { Conditions } from '../dist/support.js';
import { Portable } from '../dist/portable.js';

const HTML = `<main><h1>Settings</h1>
<form onsubmit="return false">
  <label>Email <input name="email"></label>
  <div class="field"><span>Nickname</span><input placeholder="Your nickname"></div>
  <button type="button" id="save" onclick="document.title='saved'"><div><span><i>💾</i><span>Save changes</span></span></div></button>
  <div role="button" tabindex="0" onclick="document.title='custom'"><span>Custom <b>Go</b></span></div>
  <button type="button" onclick="document.title='plain'">Save</button>
  <button type="button" style="display:none" onclick="document.title='hidden'">Hidden</button>
  <button type="button" onclick="document.title='delete-1'"><span>Delete</span></button>
  <button type="button" onclick="document.title='delete-2'"><span>Delete</span></button>
</form></main>`;

let browser, page;
const run = (p, m) => Finder.resolve(page, p, m);
const click = async (p) => { const r = await run(p, 'click'); if (!('fail' in r)) await r.loc.click(); return r; };

test.before(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); page = await browser.newPage(); });
test.after(async () => { await browser?.close(); });
test.beforeEach(async () => { await page.setContent(HTML); await page.evaluate(() => { document.title = ''; }); });

test('direct and portable operations do not activate the tab', async t => {
  const front = t.mock.method(page, 'bringToFront', async () => { throw Error('unexpected activation'); });
  const engine = new Engine(async () => {}); engine.page = async () => page;
  for (const step of [{op:'hover',selector:'#save'},{op:'click',selector:'#save'},{op:'press',selector:'input[name=email]',key:'Enter'}]) {
    assert.equal((await engine.run(step.op, step)).sideEffect, 'applied');
    assert.equal((await Portable.perform(page, step)).sideEffect, 'applied');
  }
  assert.equal(front.mock.callCount(), 0);
});

test('candidate details distinguish offscreen duplicates and expose bounded state without form values', async () => {
  await page.setContent('<div class="mode active" data-state="on" data-id="private"><button aria-pressed="true">More</button></div><button style="margin-top:200vh">More</button><input type="checkbox" value="private" checked disabled>');
  const query = { role:'button', name:'More', exact:true };
  const plain = await Finder.locate(page, query);
  assert.deepEqual(plain.candidates.map(c=>[c.visible,c.inViewport,c.state]),[[true,true,undefined],[true,false,undefined]]);
  const { candidates } = await Finder.locate(page, { ...query, details:true });
  assert.deepEqual(candidates.map(c=>c.ref),plain.candidates.map(c=>c.ref));
  assert.ok(candidates[1].rect.y > candidates[0].rect.y);
  assert.equal(candidates[0].state[0]['aria-pressed'],'true');
  assert.deepEqual(candidates[0].state[1],{tag:'div',class:'mode active','data-state':'on'});
  const check = await Finder.locate(page,{selector:'input',details:true});
  assert.deepEqual(check.candidates[0].state[0],{tag:'input',checked:true,disabled:true});
  assert.equal(JSON.stringify(check.candidates[0].state).includes('private'),false);
  assert.throws(()=>Broker.validate('locate',{...query,details:'yes'}));
});

test('compact matches retain link refs after long URLs and full scope returns the exact URL', async () => {
  const url = 'https://example.org/?q='+'x'.repeat(6000);
  await page.setContent('<a href="'+url+'">Item A</a><a href="/second">Item B</a>');
  const result = await Finder.snapshot(page,{match:'Item',compact:true,maxChars:450});
  assert.equal((result.tree.match(/- link "Item [AB]" \[ref=/g) ?? []).length,2);
  assert.equal(result.truncated,true);
  assert.ok(!result.tree.includes('?q='));
  const ref = result.tree.match(/Item A" \[ref=(\w+)\]/)[1];
  const [item] = (await Finder.locate(page,{ref,quick:true,details:true})).candidates;
  assert.equal(item.ref,ref);
  assert.equal(item.linkOrigin,'https://example.org');
  assert.equal(item.selector,undefined);
  assert.equal(JSON.stringify(item).includes('?q='),false);
  const full = await Finder.snapshot(page,{scopeRef:ref,compact:false});
  assert.ok(full.tree.includes(url));
});

test('visibility waits inspect all matches without generating selectors', async () => {
  await page.setContent('<button hidden>More</button>'.repeat(20)+'<button>More</button>');
  const check = condition => Conditions.run({condition,value:'button',sessionId:'s',pageId:'p',timeoutMs:0},
    (_method,p)=>Finder.locate(page,p));
  assert.equal((await check('visible')).passed,true);
  assert.equal((await check('hidden')).passed,false);
  await page.locator('button').last().evaluate(el=>el.hidden=true);
  assert.equal((await check('hidden')).passed,true);
});

test('large snapshot assigns live identity refs with one browser evaluation', async () => {
  await page.setContent(Array.from({length: 200}, (_, i) => `<button onclick="document.title='${i}'">B${i}</button>`).join(''));
  const impl = page._connection.toImpl(page.mainFrame());
  const original = impl.selectors.callOnSelector;
  let batches = 0;
  impl.selectors.callOnSelector = function(target, fn, arg) {
    if (arg?.refs) batches++;
    return original.call(this, target, fn, arg);
  };
  try {
    const result = await Finder.snapshot(page, {});
    assert.equal((result.tree.match(/- button /g) ?? []).length, 200);
    assert.equal(batches, 1);
    const ref = result.tree.match(/button "B199" \[ref=([a-z0-9]+)\]/)[1];
    await (await Refs.loc(page, ref)).click();
    assert.equal(await page.title(), '199');
  } finally { impl.selectors.callOnSelector = original; }
});

test('snapshot is a compact tree with refs and no anonymous wrappers', async () => {
  const s = await Finder.snapshot(page, {});
  assert.match(s.tree, /button "💾Save changes" \[ref=[a-z0-9]+\]/);
  assert.doesNotMatch(s.tree, /- generic \[ref=[a-z0-9]+\]:?$/m);
  assert.ok(s.refs > 5);
  assert.equal(s.sideEffect, 'none');
  const scoped = await Finder.snapshot(page, { scope: 'form', maxChars: 60 });
  assert.equal(scoped.truncated, true);
  assert.equal((await Finder.snapshot(page, { scope: '#nope' })).error, 'scope_not_found');
});

test('ref from snapshot clicks a button whose text is nested several levels deep', async () => {
  const s = await Finder.snapshot(page, {});
  const ref = s.tree.match(/button "💾Save changes" \[ref=([a-z0-9]+)\]/)[1];
  const r = await click({ ref });
  assert.equal(r.how, 'ref');
  assert.equal(await page.title(), 'saved');
});

test('describing the target or calling locate does not invalidate refs the agent holds', async () => {
  const s = await Finder.snapshot(page, {});
  const ref = s.tree.match(/button "💾Save changes" \[ref=([a-z0-9]+)\]/)[1];
  await Finder.locate(page, { role: 'button', name: 'Delete' });
  const r = await run({ ref }, 'click');
  assert.equal(r.how, 'ref');
  const target = await Finder.target(page, r.loc);
  assert.equal(target.role, 'button');
  await r.loc.click({ timeout: 2000 });
  assert.equal(await page.title(), 'saved');
});

test('stale ref refuses after a re-render, even with identical role and name', async () => {
  const s = await Finder.snapshot(page, {});
  const ref = s.tree.match(/button "Custom Go" \[ref=([a-z0-9]+)\]/)[1];
  await page.setContent(HTML);
  const r = await click({ ref });
  assert.equal(r.fail.error, 'ref_stale');
  assert.equal(await page.title(), '');
  const gone = await run({ ref: 'e999' }, 'click');
  assert.equal(gone.fail.error, 'ref_stale');
});

test('XPath text() on nested text is rewritten instead of failing', async () => {
  const r = await click({ selector: '//button[text()="Delete"]' });
  assert.equal(r.fail.error, 'selector_ambiguous');
  assert.equal(r.fail.candidates.length, 2);
  assert.equal(await page.title(), '');
  const ok = await click({ selector: '//div[@role="button"][contains(text(),"Custom")]' });
  assert.equal(ok.how.startsWith('xpath-normalize-space'), true);
  assert.match(ok.hint, /direct children/);
  assert.equal(await page.title(), 'custom');
});

test('exact XPath text does not silently become fuzzy name matching', async () => {
  const r = await click({ selector: '//button[text()="Save changes"]' });
  assert.equal(r.fail.error, 'selector_not_found');
  assert.equal(await page.title(), '');
});

test('text match on an inner span is retargeted to the button', async () => {
  const r = await click({ selector: 'text=Save changes' });
  assert.match(r.how, /actionable-ancestor$/);
  assert.equal(await r.loc.evaluate(e => e.id), 'save');
  assert.equal(await page.title(), 'saved');
});

test('explicit text and jQuery :contains are accepted', async () => {
  assert.match((await click({ selector: 'text=Custom Go' })).how, /^selector/);
  assert.equal(await page.title(), 'custom');
  assert.equal((await click({ selector: 'button:contains("Save changes")' })).how, 'jquery-contains');
  assert.equal(await page.title(), 'saved');
});

test('ambiguity and absence refuse without acting and offer unique selectors', async () => {
  const r = await run({ selector: 'button' }, 'click');
  assert.equal(r.fail.error, 'selector_ambiguous');
  for (const c of r.fail.candidates) assert.equal(await page.locator(c.selector).count(), 1, c.selector);
  const miss = await run({ selector: '#missing-node' }, 'click');
  assert.equal(miss.fail.error, 'selector_not_found');
  assert.equal(miss.fail.sideEffect, 'none');
  assert.equal((await run({ selector: '//*[' }, 'click')).fail.error, 'selector_invalid');
  assert.equal(await page.title(), '');
});

test('hidden duplicates are ignored when exactly one match is visible', async () => {
  await page.setContent('<button style="display:none">Go</button><button onclick="document.title=\'go\'">Go</button>');
  const r = await click({ selector: 'button' });
  assert.equal(r.how, 'selector+visible');
  assert.equal(await page.title(), 'go');
});

test('fill finds fields by label, placeholder or wrapper', async () => {
  let r = await run({ selector: 'internal:label="Email"s' }, 'fill'); await r.loc.fill('a@b.c');
  assert.equal(await page.inputValue('input[name=email]'), 'a@b.c');
  r = await run({ selector: 'input[placeholder="Your nickname"]' }, 'fill');
  assert.equal(r.how, 'selector');
  r = await run({ selector: '.field' }, 'fill');
  assert.equal(r.how, 'selector+inner-field');
  assert.equal((await run({ selector: 'h1' }, 'fill')).fail.error, 'not_fillable');
});

test('locate returns verified selectors and the actionable ancestor', async () => {
  const r = await Finder.locate(page, { text: 'Save changes' });
  assert.equal(r.count, 1);
  const [c] = r.candidates;
  assert.equal(c.actionable.role, 'button');
  assert.equal(await page.locator(c.actionable.selector).count(), 1);
  const byRole = await Finder.locate(page, { role: 'button', name: 'Delete' });
  assert.equal(byRole.count, 2);
  assert.notEqual(byRole.candidates[0].selector, byRole.candidates[1].selector);
  assert.equal((await Finder.locate(page, {})).error, 'locate_query_empty');
});

test('rewrite and snapshot helpers', () => {
  assert.deepEqual(Rewrite.texts('//button[text()="Save"]'), ['Save']);
  assert.deepEqual(Rewrite.texts('Log in'), ['Log in']);
  assert.equal(Rewrite.role('//a[contains(text(),"x")]'), 'link');
  assert.equal(Snapshot.compact('- generic [ref=e1]:\n  - button "A" [ref=e2]\n- generic [ref=e3]'), '- button "A" [ref=e2]');
});

test('broker validates selector/ref parameters', () => {
  const ok = p => { try { Broker.validate(p.m, p); return true; } catch { return false; } };
  assert.equal(ok({ m: 'click', selector: 'a' }), true);
  assert.equal(ok({ m: 'click', ref: 'e3' }), true);
  assert.equal(ok({ m: 'click', ref: 'e3', selector: 'a' }), false);
  assert.equal(ok({ m: 'click' }), false);
  assert.equal(ok({ m: 'click', ref: 'E 1' }), false);
  assert.equal(ok({ m: 'fill', ref: 'e3' }), false);
  assert.equal(ok({ m: 'locate' }), false);
  assert.equal(ok({ m: 'locate', role: 'button', name: 'x' }), true);
  assert.equal(ok({ m: 'snapshot', depth: 0 }), false);
  assert.equal(ok({ m: 'snapshot' }), true);
});

test('failed scoped selectors and tag selectors never broaden to page text', async () => {
  await page.setContent('<section class="modal"><button>Cancel</button></section><button>OK</button><div role="button">button</div>');
  for (const selector of ['.modal button:has-text("OK")', '//section[@class="modal"]//button[text()="OK"]', 'a']) {
    const r = await run({ selector }, 'click');
    assert.equal(r.fail.error, 'selector_not_found', selector);
  }
  assert.equal(Rewrite.contains('[title=":contains("]'), undefined);
  assert.equal(Rewrite.all('//button[text()="OK"] | //a', 'click').length, 1);
});

test('visibility checks include matches after the first twenty', async () => {
  await page.setContent('<button>Go</button>' + '<button hidden>Go</button>'.repeat(25) + '<button>Go</button>');
  assert.equal((await run({ selector: 'button' }, 'click')).fail.error, 'selector_ambiguous');
  await page.locator('button').first().evaluate(el => el.hidden = true);
  const r = await run({ selector: 'button' }, 'click');
  assert.equal(r.how, 'selector+visible');
  assert.equal(await r.loc.evaluate(el => el === document.querySelector('button:last-child')), true);
});

test('identity refs survive names, scoped snapshots and same-document navigation', async () => {
  const first = await Finder.locate(page, { selector: '#save' });
  const ref = first.candidates[0].ref;
  await page.locator('#save').evaluate(el => { el.textContent = 'Renamed'; history.replaceState({}, '', '#changed'); });
  await Finder.snapshot(page, { scope: 'h1' });
  const again = await Finder.locate(page, { selector: '#save' });
  assert.equal(again.candidates[0].ref, ref);
  assert.equal((await run({ ref }, 'click')).how, 'ref');
  await page.goto('data:text/html,<button id="save">Renamed</button>');
  assert.equal((await run({ ref }, 'click')).fail.error, 'ref_stale');
});

test('outline refs expand regions, scope isolates identical controls, counts are emitted only', async () => {
  await page.setContent('<main><section aria-label="Orders"><h2>Orders</h2><ul><li>Order A<button>Delete</button></li></ul></section><section aria-label="Account"><button>Delete</button></section></main>');
  const outline = await Finder.snapshot(page, { outline: true });
  assert.doesNotMatch(outline.tree, /button "Delete"/);
  const ref = outline.tree.match(/region "Orders" \[ref=([a-z0-9]+)\]/)[1];
  const scope = await Finder.snapshot(page, { scopeRef: ref });
  assert.match(scope.tree, /Order A/); assert.doesNotMatch(scope.tree, /Account/);
  const found = await Finder.locate(page, { scopeRef: ref, role: 'button', name: 'Delete' });
  assert.equal(found.count, 1); assert.match(found.candidates[0].context.text, /Order A/);
  assert.equal(found.candidates[0].selectorUnique, true);
  assert.equal((await Finder.snapshot(page, { scope: 'section' })).error, 'scope_ambiguous');
  assert.equal((await Finder.snapshot(page, { scope: 'main', scopeRef: ref })).error, 'scope_conflict');
  const tiny = await Finder.snapshot(page, { maxChars: 1 });
  assert.equal(tiny.tree, ''); assert.equal(tiny.refs, 0); assert.equal(tiny.truncated, true);
  const short = await Finder.snapshot(page, { maxChars: 180 });
  assert.equal(short.refs, [...short.tree.matchAll(/\[ref=/g)].length);
  assert.ok(short.tree.length <= 180);
});

test('candidate count reports omissions and candidate refs target exact identities', async () => {
  await page.setContent('<ul>' + Array.from({ length: 23 }, (_, i) => `<li>Order ${i}<button>Delete</button></li>`).join('') + '</ul>');
  const r = await Finder.locate(page, { role: 'button', name: 'Delete' });
  assert.equal(r.count, 23); assert.equal(r.shown, 10); assert.equal(r.truncated, true);
  const ref = r.candidates[8].ref;
  await page.locator('li').first().evaluate(el => el.remove());
  const selected = await run({ ref }, 'click');
  assert.match(await selected.loc.evaluate(el => el.parentElement.textContent), /Order 8/);
});

test('pointer adapter keeps hit testing and stable geometry with stalled frames', async t => {
  const client = page._connection.toImpl(page).delegate._mainFrameSession._client;
  const send = client.send.bind(client);
  let intercepted = 0;
  t.mock.method(client, 'send', (method, params, ...rest) => {
    const adjusted = pointerCheck(method, params);
    if (adjusted) intercepted++;
    return send(method, adjusted ?? params, ...rest);
  });
  await page.locator('#save').click({timeout:1500});
  assert.equal(await page.title(), 'saved');
  assert.equal(intercepted, 1);
  const ref = await Refs.issue(page.locator('#save'));
  const loc = await Refs.loc(page,ref);
  const previous = await Refs.read(loc, ({injected}) => {
    const original = injected.utils.builtins.requestAnimationFrame;
    injected.utils.builtins.requestAnimationFrame = () => 0;
    globalThis.restoreFrame = () => { injected.utils.builtins.requestAnimationFrame = original; };
    return typeof original;
  }, null);
  assert.equal(previous, 'function');
  try {
    await page.evaluate(() => { document.title = ''; });
    await page.locator('#save').click({timeout:1000});
    assert.equal(await page.title(), 'saved');
    await page.evaluate(() => {
      document.title = '';
      globalThis.move = setInterval(() => {
        const el = document.querySelector('#save');
        el.style.transform = 'translateX(' + (++el.tabIndex) + 'px)';
      }, 12);
    });
    await assert.rejects(page.locator('#save').click({timeout:390}), /not stable/);
    await page.evaluate(() => {
      clearInterval(globalThis.move);
      document.querySelector('main').insertAdjacentHTML('beforeend','<div style="position:fixed;inset:0;background:white"></div>');
    });
    await assert.rejects(page.locator('#save').click({timeout:450}), /intercepts pointer/);
    assert.equal(await page.title(), '');
  } finally {
    await page.evaluate(() => clearInterval(globalThis.move));
    await Refs.read(loc, () => { globalThis.restoreFrame(); delete globalThis.restoreFrame; }, null);
  }
});

test('timing is opt-in and preserves live target identity, recording and hit testing', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  assert.throws(() => Broker.validate('click', {selector:'#save',timing:1}));
  const ref = (await Finder.locate(page,{text:'Save changes',exact:true,quick:true})).candidates[0].ref;
  let recorded;
  const r = await engine.run('click', {ref,timing:true,observe:{scope:'main'}}, t=>{ recorded=t; });
  assert.equal(r.sideEffect,'applied');
  assert.match(r.strategy,/actionable-ancestor/);
  assert.deepEqual(recorded,r.target.portable);
  assert.equal(recorded.role,'button');
  assert.equal(await page.title(),'saved');
  for (const key of ['resolve','metadata','portable','record','prepare','input','observe']) {
    assert.ok(r.timing.stages[key].ms >= 0);
    assert.ok(Number.isInteger(r.timing.stages[key].commands));
  }
  assert.doesNotMatch(JSON.stringify(r.timing), /Save|ref|button/);
  await page.setContent('<button onclick="document.title=\'wrong\'">Go</button><div style="position:fixed;inset:0;background:white"></div>');
  page.setDefaultTimeout(350);
  try {
    const blocked = await engine.run('click',{selector:'button'});
    assert.equal(blocked.timing,undefined);
    assert.equal(blocked.sideEffect,'none');
    assert.equal(blocked.error,'target_obscured');
    assert.notEqual(await page.title(),'wrong');
  } finally { page.setDefaultTimeout(30000); }
});

test('action observations are opt-in, bounded, redacted and separate from execution', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  const none = await engine.run('click', { selector: '#save' });
  assert.equal(none.sideEffect, 'applied'); assert.equal('observed' in none, false);
  const secret = 'private-value-482';
  const filled = await engine.run('fill', { selector: 'input[name=email]', value: secret, observe: { scope: 'form', maxChars: 1000 } });
  assert.equal(filled.sideEffect, 'applied'); assert.equal(filled.observed, true);
  assert.equal(filled.after.navigated, false); assert.doesNotMatch(JSON.stringify(filled), /private-value-482/);
  assert.equal(await page.inputValue('input[name=email]'), secret);
  const missing = await engine.run('click', { selector: '#save', observe: { scope: '#missing' } });
  assert.equal(missing.sideEffect, 'applied'); assert.equal(missing.observed, false); assert.equal(missing.observationError, 'scope_not_found');
  assert.equal(await page.title(), 'saved');
});

test('navigation observation refuses an old scopeRef without expanding to the new page', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  const scope = (await Finder.locate(page, { selector: 'form' })).candidates[0].ref;
  await page.locator('#save').evaluate(el => el.setAttribute('onclick', "document.open();document.write('<h1>new document content</h1>');document.close()"));
  const r = await engine.run('click', { selector: '#save', observe: { scopeRef: scope } });
  assert.equal(r.sideEffect, 'applied'); assert.equal(r.observed, false); assert.equal(r.observationError, 'ref_stale');
  assert.equal(r.after, undefined);
});

test('observation success cannot turn an uncertain action into success', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  await page.locator('#save').evaluate(el => el.disabled = true);
  page.setDefaultTimeout(200);
  try {
    const r = await engine.run('click', { selector: '#save', observe: {} });
    assert.equal(r.sideEffect, 'possible'); assert.equal(r.error, 'outcome_unknown'); assert.equal(r.observed, true);
  } finally { page.setDefaultTimeout(30000); }
});

test('broker rejects invalid and conflicting nested observation parameters', () => {
  assert.doesNotThrow(() => Broker.validate('click',{selector:'button',observe:'target'}));
  for (const method of ['fill','press','hover']) {
    assert.throws(() => Broker.validate(method,{selector:'button',key:'Enter',value:'x',observe:'target'}),/invalid_params/);
  }
  for (const observe of [true, 'page', [], { maxChars: 0 }, { scope: 'a', scopeRef: 'tabc' }, { extra: true }]) {
    assert.throws(() => Broker.validate('click', { selector: 'button', observe }));
  }
  assert.doesNotThrow(() => Broker.validate('click', { ref: 't' + 'a'.repeat(32) + 'e12', observe: { maxChars: 20 } }));
});

test('incomplete uniqueness verification refuses before any action', async () => {
  const visible = Finder.visible;
  Finder.visible = async () => undefined;
  try {
    const r = await click({ selector: 'button' });
    assert.equal(r.fail.error, 'uniqueness_unverified'); assert.equal(r.fail.sideEffect, 'none');
    assert.equal(await page.title(), '');
  } finally { Finder.visible = visible; }
});

test('observation timeout does not repeat a write or change its outcome', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  await page.locator('#save').evaluate(el => el.setAttribute('onclick', "document.title=String(+(document.title||0)+1)"));
  const snapshot = Finder.snapshot;
  Finder.snapshot = async () => new Promise(resolve => setTimeout(() => resolve({ url: '', title: '', tree: '', truncated: false }), 3200));
  try {
    const r = await engine.run('click', { selector: '#save', observe: {} });
    assert.equal(r.sideEffect, 'applied'); assert.equal(r.observed, false); assert.equal(r.observationError, 'observation_timeout');
    assert.equal(await page.title(), '1');
    await new Promise(resolve => setTimeout(resolve, 250));
  } finally { Finder.snapshot = snapshot; }
});

test('post-action observation honors read policy without undoing the action', async () => {
  const engine = new Engine(async () => {}, () => false); engine.page = async () => page;
  const r = await engine.run('click', { selector: '#save', observe: {} });
  assert.equal(r.sideEffect, 'applied'); assert.equal(r.observationError, 'observation_denied'); assert.equal(r.after, undefined);
});

test('filling an existing textarea value never echoes it through target metadata', async () => {
  const value = 'private-existing-value'.repeat(20);
  await page.setContent(`<section><textarea>${value}</textarea></section>`);
  const engine = new Engine(async () => {}); engine.page = async () => page;
  const r = await engine.run('fill', { selector: 'textarea', value });
  assert.equal(r.sideEffect, 'applied'); assert.equal(JSON.stringify(r).includes('private-existing-value'), false);
});

test('hover keeps the inner target and pressing Enter uses the focused field', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  await page.setContent('<button><span id="menu" onmouseenter="document.title=\'open\'">Menu</span></button><input aria-label="Search" onkeydown="document.title=event.key">');
  const ref = (await Finder.locate(page, {role:'textbox',name:'Search'})).candidates[0].ref;
  assert.equal((await engine.run('hover',{selector:'#menu'})).sideEffect,'applied');
  assert.equal(await page.title(),'open');
  assert.equal((await engine.run('press',{ref,key:'Enter'})).sideEffect,'applied');
  assert.equal(await page.title(),'Enter');
  await page.locator('input').evaluate(el=>el.remove());
  assert.equal((await engine.run('press',{ref,key:'Enter'})).error,'ref_stale');
});

test('incidental quantities redact the field without mangling refs, titles or unrelated prices', async () => {
  const engine = new Engine(async () => {}); engine.page = async () => page;
  await page.setContent('<title>Cart 12</title><main><button>Continue</button><input type="checkbox"><input aria-label="Quantity" value="1"><input aria-label="Search"><h1>Price 129</h1></main>');
  const r = await engine.run('fill',{selector:'input[aria-label=Search]',value:'private-482',observe:{}});
  assert.equal(r.after.title,'Cart 12');
  assert.match(r.after.tree,/Price 129/);
  assert.match(r.after.tree,/button "Continue"/);
  assert.match(r.after.tree,/Quantity.*: \[redacted\]/);
  assert.doesNotMatch(JSON.stringify(r),/private-482/);
  const ref = r.after.tree.match(/Quantity.*?\[ref=([a-z0-9]+)\]/)[1];
  assert.equal((await Finder.locate(page,{ref})).count,1);
});

test('generic pointer labels replay only when unique, exact, non-editable and on the same node', async () => {
  await page.setContent('<style>div,span{cursor:pointer}</style><div>降价</div><div>降价中</div><div>重复</div><span>重复</span><div contenteditable>private</div><div><span>nested</span></div>');
  const lookup = async selector => (await Finder.locate(page, {selector})).candidates[0];
  const filter = await lookup('div:first-of-type');
  assert.deepEqual(filter.portable,{text:'降价'});
  assert.equal(await page.locator(filter.selector).count(),1);
  assert.equal((await lookup('div:nth-of-type(3)')).portable,undefined);
  assert.equal((await lookup('div[contenteditable]')).portable,undefined);
  assert.equal((await lookup('div:last-of-type')).portable,undefined);
});

test('name without role finds accessible labels, terms apply to one control and preserve scope', async () => {
  await page.setContent('<button aria-label="Next page 2"><i></i></button>' +
    '<section><button>Blue length 120</button><button>Blue length 200</button>' +
    '<span style="cursor:pointer">Select type</span></section>' +
    '<button>Blue length 120</button><button>Red</button>');
  Broker.validate('locate',{name:'Next page'});
  const pageButton = await Finder.locate(page,{name:'next page',quick:true});
  assert.equal(pageButton.count,1);
  assert.equal(pageButton.candidates[0].name,'Next page 2');
  const scoped = await Finder.locate(page,{scope:'section',terms:['120','BLUE'],quick:true});
  assert.equal(scoped.count,1);
  assert.equal(scoped.candidates[0].name,'Blue length 120');
  assert.equal((await Finder.locate(page,{terms:['Red','120']})).count,0);
  assert.equal((await Finder.locate(page,{terms:['Blue','120'],quick:true})).count,2);
  assert.equal((await Finder.locate(page,{name:'Select type',quick:true})).count,1);
  assert.equal((await Finder.locate(page,{name:'next page 2',exact:true})).count,0);
  const ref = scoped.candidates[0].ref;
  await page.locator('section button').first().evaluate(el => el.replaceWith(el.cloneNode(true)));
  assert.equal((await Finder.resolve(page,{ref},'click')).fail.error,'ref_stale');
  for (const params of [{terms:[]},{terms:[' ']},{terms:['one'],role:'link'},{terms:['one'],exact:true},
    {terms:['A'],ref:'t1'},{terms:['A'],selector:'a'},{terms:Array(9).fill('A')},{terms:['a'.repeat(101)]}])
    assert.throws(()=>Broker.validate('locate',params),/invalid_params/);
});

test('literal snapshot alternatives include neighbors while keeping pipes literal', async () => {
  await page.setContent('<button>One</button><p>before</p><p>middle</p><p>after</p><button>Two</button><button>One|Two</button>');
  const r = await Finder.snapshot(page,{compact:true,match:['one','two']});
  assert.match(r.tree,/button "One"/);
  assert.match(r.tree,/button "Two"/);
  assert.doesNotMatch(r.tree,/middle/);
  const literal = await Finder.snapshot(page,{match:'One|Two'});
  assert.doesNotMatch(literal.tree,/button "One"/);
  assert.match(literal.tree,/One\|Two/);
  for (const match of [[],[''],['A',false],Array(9).fill('X')])
    assert.throws(()=>Broker.validate('snapshot',{match}),/invalid_params/);
  Broker.validate('snapshot',{match:['one','two']});
});

test('limited name and text searches keep complete captions and disambiguate before truncation', async () => {
  await page.setContent('<aside><button>42</button></aside><main>' +
    Array.from({length:32},(_,i)=>'<a href="#'+i+'">Project 42 report '+i+'</a>').join('') +
    '<button aria-label="Open entry 42 of 100">42</button><button>42</button></main>');
  const byName = await Finder.locate(page,{scope:'main', name:'42', quick:true});
  assert.equal(byName.count,34);
  assert.equal(byName.truncated,true);
  assert.equal(byName.candidates.length,10);
  assert.equal(byName.candidates[0].name,'42');
  assert.equal(byName.candidates[1].name,'Open entry 42 of 100');
  const byText = await Finder.locate(page,{scope:'main', text:'42', quick:true});
  assert.equal(byText.count,34);
  assert.equal(byText.candidates[0].name,'Open entry 42 of 100');
  assert.equal(byText.candidates[0].ref,byName.candidates[1].ref);
  assert.equal(byText.candidates[1].ref,byName.candidates[0].ref);
  assert.equal(new Set(byText.candidates.map(c=>c.ref)).size,10);
  await page.locator('main button').last().evaluate(e=>e.remove());
  const missing = await Finder.locate(page,{scope:'main',name:'42',exact:true,quick:true});
  assert.equal(missing.count,0);
  assert.match(missing.hint,/visible caption/);
  const exact = await Finder.locate(page,{scope:'main',text:'42',exact:true,quick:true});
  assert.equal(exact.count,1);
  assert.equal(exact.candidates[0].ref,byName.candidates[1].ref);
});

test('name and terms group repeated captions but retain distinct choices and nested actions', async () => {
  await page.setContent('<main>' +
    '<div style="cursor:pointer" aria-label="Blue wool"><img alt="Blue wool"><span title="Blue wool">Blue wool</span></div>' +
    '<button>Blue wool</button>' +
    '<div style="cursor:pointer" aria-label="Blue wool"><span role="button" tabindex="0">Blue wool</span></div>' +
    '<aside><div style="cursor:pointer" aria-label="Blue wool"><span onclick="void 0" title="Blue wool">Blue wool</span></div></aside>' +
    '</main>');
  const names = await Finder.locate(page,{name:'Blue wool',exact:true,quick:true});
  const terms = await Finder.locate(page,{terms:['WOOL','blue'],quick:true});
  assert.equal(names.count,6);
  assert.deepEqual(names.candidates.map(x=>x.tag), ['div','button','div','span','div','span']);
  assert.deepEqual(terms.candidates.map(x=>x.ref), names.candidates.map(x=>x.ref));
  const byText = await Finder.locate(page,{scope:'main > div:first-child',text:'Blue wool',exact:true,quick:true});
  assert.equal(byText.candidates[0].tag,'span');
  const scoped = await Finder.locate(page,{scope:'aside',terms:['blue','wool'],quick:true});
  assert.equal(scoped.count,2);
});
