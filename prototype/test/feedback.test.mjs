import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { Engine } from '../dist/engine.js';
import { Feedback } from '../dist/feedback.js';
import { Refs } from '../dist/refs.js';
import { Finder } from '../dist/locator.js';
import { Viewport } from '../dist/viewport.js';

let browser;
test.before(async () => { browser = await chromium.launch({ channel: 'chrome', headless: true }); });
test.after(async () => { await browser?.close(); });

async function fixture(t, body, observeAllowed) {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
  await page.goto('https://fixture.test/start');
  const engine = new Engine(async () => {}, observeAllowed);
  engine.page = async () => page;
  return { page, run: (method, params) => engine.run(method, params) };
}

const toggle = `<button aria-pressed="false" onclick="this.setAttribute('aria-pressed', 'true'); document.title='clicked'">Toggle</button>`;

test('click reports explicit state separately from changes in nearby CSS markers', async t => {
  const { page, run } = await fixture(t, `<main aria-current="step" class="menu-inactive">
    <section class="item--selected customer-private" data-state="account-private">
      <button aria-pressed="false" aria-selected="true" aria-current="value-private" onclick="
        this.setAttribute('aria-pressed','true'); this.removeAttribute('aria-selected'); this.disabled=true;
        this.parentElement.className='isHighlighted--customer44 not-selected other-private';
        this.parentElement.parentElement.className='menu-active';
      ">Choice</button>
      <input value="form-private">
    </section></main>`);
  const ref = await Refs.issue(page.getByRole('button'));
  const result = await run('click', { ref, timing: true });
  assert.equal(result.sideEffect, 'applied');
  assert.equal(result.target.ref, ref);
  assert.deepEqual(result.feedback, {
    semantic: [{ depth: 0, selected: null, pressed: true, disabled: true }, { depth: 2, current: 'step' }],
    styles: [{ depth: 1, added: ['highlighted'], removed: ['selected'] }, { depth: 2, added: ['active'] }],
  });
  assert.doesNotMatch(JSON.stringify(result.feedback), /Choice|customer|private/);
  for (const stage of ['feedbackBefore', 'input', 'feedback']) assert.ok(result.timing.stages[stage].ms >= 0);
  assert.equal(result.observed, undefined);
  assert.equal(result.after, undefined);
});

test('target-only click reads the pinned state without a page tree or an extra write', async t => {
  const {page,run} = await fixture(t, '<input type="checkbox" aria-label="Option">');
  const result = await run('click',{selector:'input',observe:'target',timing:true});
  assert.equal(result.sideEffect,'applied');
  assert.equal(result.after,undefined);
  assert.equal(result.observed,undefined);
  assert.equal(result.timing.stages.observe,undefined);
  assert.deepEqual(result.feedback,{semantic:[{depth:0,checked:true}]});
  assert.equal(await page.locator('input').isChecked(),true);
  const denied = await fixture(t, toggle, () => false);
  const hidden = await denied.run('click',{selector:'button',observe:'target'});
  assert.equal(hidden.sideEffect,'applied');
  assert.equal(hidden.feedback,undefined);
  assert.equal(hidden.after,undefined);
});

test('native checked state coexists with existing scoped observation', async t => {
  const { run } = await fixture(t, '<main><input type="checkbox" aria-label="Choice" value="form-private"></main>');
  const result = await run('click', { selector: 'input', observe: { scope: 'main' } });
  assert.equal(result.sideEffect, 'applied');
  assert.deepEqual(result.feedback, { semantic: [{ depth: 0, checked: true }] });
  assert.equal(result.observed, true);
  assert.equal(result.after.navigated, false);
  assert.match(result.after.tree, /checkbox/);
});

test('opt-out, denied observation and revocation all preserve the click', async t => {
  let checks = 0;
  let allowance = 0;
  const { page, run } = await fixture(t, toggle, () => ++checks <= allowance);
  for (const [limit, expectedChecks, observe] of [[0, 0, false], [0, 1, undefined], [1, 2, undefined], [2, 3, undefined]]) {
    checks = 0;
    allowance = limit;
    await page.locator('button').evaluate(node => {
      node.setAttribute('aria-pressed', 'false');
      document.title = '';
    });
    const result = await run('click', { selector: 'button', observe, timing: true });
    assert.equal(result.sideEffect, 'applied');
    assert.equal(result.feedback, undefined);
    assert.equal(checks, expectedChecks);
    assert.equal(await page.title(), 'clicked');
    if (observe === false) assert.equal(result.timing.stages.feedbackBefore, undefined);
  }
});

test('replacement loses feedback but a same-document address change retains the pinned target', async t => {
  const { page, run } = await fixture(t, `<button aria-pressed="false" onclick="
    const next = this.cloneNode(true); next.setAttribute('aria-pressed','true'); this.replaceWith(next);
  ">Replace</button><button aria-pressed="false" onclick="
    this.setAttribute('aria-pressed', 'true'); history.pushState({}, '', '/changed');
  ">Change URL</button>`);
  const replaced = await run('click', { selector: 'button:first-child' });
  assert.equal(replaced.sideEffect, 'applied');
  assert.equal(await page.locator('button').first().getAttribute('aria-pressed'), 'true');
  assert.equal(replaced.feedback, undefined);
  const navigated = await run('click', { selector: 'button:last-child', observe:{compact:true} });
  assert.equal(navigated.sideEffect, 'applied');
  assert.equal(page.url(), 'https://fixture.test/changed');
  assert.equal(navigated.after.navigated,true);
  assert.equal(navigated.after.documentChanged,false);
  assert.deepEqual(navigated.feedback, {semantic:[{depth:0,pressed:true}]});
});

test('a same-document URL change rechecks observation permission on the new path', async t => {
  const { page, run } = await fixture(t, `<button aria-pressed="false" onclick="
    this.setAttribute('aria-pressed', 'true'); history.pushState({}, '', '/private');
  ">Change URL</button>`, (_, url) => new URL(url).pathname === '/start');
  const result = await run('click', { selector: 'button' });
  assert.equal(result.sideEffect, 'applied');
  assert.equal(page.url(), 'https://fixture.test/private');
  assert.equal(result.feedback, undefined);
});

test('background click stays on its pinned page and cross-origin child state stays private', async t => {
  const { page, run } = await fixture(t, toggle + '<iframe title="Other"></iframe>');
  await page.route('https://other.test/**', route => route.fulfill({ contentType: 'text/html', body: toggle }));
  await page.locator('iframe').evaluate(frame => { frame.src = 'https://other.test/other'; });
  const front = await page.context().newPage();
  await front.setContent('<button aria-pressed="mixed">Other tab</button>');
  await front.bringToFront();
  const activate = t.mock.method(page, 'bringToFront', async () => { throw Error('unexpected activation'); });
  const result = await run('click', { selector: 'button' });
  assert.equal(result.sideEffect, 'applied');
  assert.deepEqual(result.feedback, { semantic: [{ depth: 0, pressed: true }] });
  const button = page.frameLocator('iframe').getByRole('button');
  await button.waitFor();
  const denied = await run('click', { ref: await Refs.issue(button) });
  assert.equal(denied.sideEffect, 'applied');
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  assert.equal(denied.feedback, undefined);
  assert.equal(activate.mock.callCount(), 0);
});

test('an unavailable feedback sample leaves input applied and returns without waiting on it', async t => {
  const { page, run } = await fixture(t, toggle);
  const read = Feedback.read;
  let samples = 0;
  Feedback.read = (...args) => ++samples === 1 ? read(...args) : new Promise(() => {});
  try {
    const result = await run('click', { selector: 'button' });
    assert.equal(samples, 2);
    assert.equal(result.sideEffect, 'applied');
    assert.equal(result.feedback, undefined);
    assert.equal(await page.title(), 'clicked');
  } finally { Feedback.read = read; }
});

test('custom styling reports only a delta and never discloses class contents', async t => {
  const { run } = await fixture(t, '<div><button onclick="this.parentElement.classList.add(\'profile-name-abc\')">Style</button></div>');
  const result=await run('click',{selector:'button'});
  assert.deepEqual(result.feedback,{styles:[{depth:1,classDelta:1}]});
  assert.doesNotMatch(JSON.stringify(result.feedback),/profile|abc/);
});

test('a modal obstruction is discoverable through a filtered text layout and a targeted lookup', async t => {
  const {page,run} = await fixture(t, toggle +
    '<dialog aria-label="Permission needed"><button>Inside</button><input value="private-value"></dialog>');
  await page.locator('dialog').evaluate(el=>el.showModal());
  const view=await Viewport.read(page,{view:'layout',match:['Toggle']},async()=>assert.fail());
  assert.equal(view.controls.length,1);
  const original=view.controls[0];
  assert.equal(original.centerCovered,true);
  assert.deepEqual(original.coveredBy,{kind:'dialog',name:'Permission needed',blocking:true});
  assert.match(view.hint,/covered/);
  assert.doesNotMatch(JSON.stringify(view),/private-value/);
  const hit=await Finder.locate(page,{ref:original.ref,quick:true,details:true});
  assert.deepEqual(hit.candidates[0].coveredBy,original.coveredBy);
  const result=await run('click',{ref:original.ref,observe:'target',timing:true});
  assert.equal(result.sideEffect,'none');
  assert.equal(result.error,'target_obscured');
  assert.equal(result.coveredBy.kind,'dialog');
  assert.equal(result.coveredBy.name,undefined);
  assert.equal(result.timing.stages.input,undefined);
  assert.equal(result.timing.stages.record,undefined);
  assert.equal(await page.title(),'');
  const inside=await run('click',{selector:'dialog button'});
  assert.equal(inside.sideEffect,'applied');
  await page.locator('dialog').evaluate(el=>el.close());
  const restored=await run('click',{ref:original.ref,observe:'target'});
  assert.equal(restored.sideEffect,'applied');
  assert.equal(await page.title(),'clicked');
});

test('frame obstruction has no frame contents, URLs or form data and a transient obstruction can clear', async t => {
  const {page,run}=await fixture(t,toggle+'<iframe style="position:fixed;inset:0;width:100vw;height:100vh" title="Overlay" srcdoc="<h1>private-frame-text</h1>"></iframe>');
  const located=await Finder.locate(page,{selector:'button',quick:true});
  assert.deepEqual(located.candidates[0].coveredBy,{kind:'frame',name:'Overlay',blocking:true});
  assert.doesNotMatch(JSON.stringify(located),/private-frame-text|srcdoc|fixture.test/);
  const ref=located.candidates[0].ref;
  const blocked=await run('click',{ref});
  assert.equal(blocked.error,'target_obscured');
  assert.equal(blocked.sideEffect,'none');
  await page.evaluate(()=>setTimeout(()=>document.querySelector('iframe')?.remove(),60));
  const cleared=await run('click',{ref});
  assert.equal(cleared.sideEffect,'applied');
  assert.equal(cleared.target.coveredBy,undefined);
  assert.equal(await page.title(),'clicked');
});

test('an ordinary partial layer reports a hit hint without a modal refusal', async t => {
  const {page}=await fixture(t,'<button style="position:fixed;inset:0;width:100px;height:100px">Control</button>' +
    '<div title="private-attribute" style="position:fixed;left:40px;top:40px;width:20px;height:20px"></div>');
  const view=await Viewport.read(page,{view:'layout',match:'Control'},async()=>assert.fail());
  assert.deepEqual(view.controls[0].coveredBy,{kind:'layer'});
  assert.doesNotMatch(JSON.stringify(view),/private-attribute/);
  const located=await Finder.locate(page,{selector:'button',details:true});
  assert.deepEqual(located.candidates[0].coveredBy,{kind:'layer'});
});

test('a named full-screen layer blocks the covered control and allows its own controls', async t => {
  const {page,run}=await fixture(t,toggle +
    '<div aria-label="等待确认" style="position:fixed;inset:0;z-index:10">' +
    '<button onclick="document.title=\'inside\'">Confirm</button><input value="private-value"></div>');
  const view=await Viewport.read(page,{view:'layout',match:['Toggle']},async()=>assert.fail());
  const original=view.controls[0];
  assert.equal(original.centerCovered,true);
  assert.deepEqual(original.coveredBy,{kind:'layer',name:'等待确认',blocking:true});
  const located=await Finder.locate(page,{ref:original.ref,quick:true,details:true});
  assert.deepEqual(located.candidates[0].coveredBy,original.coveredBy);
  assert.doesNotMatch(JSON.stringify([view,located]),/private-value/);
  const blocked=await run('click',{ref:original.ref,observe:'target',timing:true});
  assert.equal(blocked.error,'target_obscured');
  assert.equal(blocked.sideEffect,'none');
  assert.equal(blocked.coveredBy.kind,'layer');
  assert.equal(blocked.coveredBy.name,undefined);
  assert.equal(blocked.timing.stages.record,undefined);
  assert.equal(blocked.timing.stages.input,undefined);
  assert.doesNotMatch(JSON.stringify(blocked),/private-value/);
  assert.equal(await page.title(),'');
  const inside=await run('click',{selector:'div button'});
  assert.equal(inside.sideEffect,'applied');
  assert.equal(await page.title(),'inside');
});

test('a modal layer uses its labelled heading without reading unrelated input values', async t => {
  const {page,run}=await fixture(t,toggle +
    '<div role="dialog" aria-modal="true" aria-labelledby="heading" style="position:fixed;inset:0;z-index:10">' +
    '<h2 id="heading">等待确认</h2><input value="private-value"></div>');
  await page.locator('input').evaluate(el=>{
    window.valueReads=0;
    Object.defineProperty(el,'value',{get(){ window.valueReads++; return 'private-value'; }});
  });
  const view=await Viewport.read(page,{view:'layout',match:['Toggle']},async()=>assert.fail());
  const original=view.controls[0];
  assert.equal(original.centerCovered,true);
  assert.equal(original.coveredBy.name,'等待确认');
  assert.equal(original.coveredBy.blocking,true);
  const located=await Finder.locate(page,{ref:original.ref,quick:true,details:true});
  assert.deepEqual(located.candidates[0].coveredBy,original.coveredBy);
  const blocked=await run('click',{ref:original.ref,timing:true});
  assert.equal(blocked.error,'target_obscured');
  assert.equal(blocked.sideEffect,'none');
  assert.equal(blocked.timing.stages.record,undefined);
  assert.equal(blocked.timing.stages.input,undefined);
  assert.doesNotMatch(JSON.stringify([view,located,blocked]),/private-value/);
  assert.equal(await page.evaluate(()=>window.valueReads),0);
});
