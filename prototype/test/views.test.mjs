import test from 'node:test';
import assert from 'node:assert/strict';
import { Views } from '../dist/views.js';

const page = (extra = {}) => ({ sessionId: 's', pageId: 'p', ...extra });
const snap = (views, extra, tree, url = 'https://a.test/') => {
  const p = views.prepare('snapshot', page(extra));
  return views.finish('snapshot', p, { url, title: 'A', tree, refs: 2, sideEffect: 'none' });
};

test('snapshot defaults to compact, bounded input and removes diff before RPC', () => {
  const views = new Views();
  const source = page({ scope: 'main', diff: true });
  const p = views.prepare('snapshot', source);
  assert.equal(p.compact, true);
  assert.equal(p.maxChars, 1600);
  assert.equal('diff' in p, false);
  assert.equal(source.compact, undefined);
});

test('same view is unchanged and changed view returns a shorter line delta with actual ref count', () => {
  const views = new Views();
  const before = '- main [ref=a]\n  - button "Save" [ref=b]\n  - button "Cancel" [ref=c]';
  snap(views, {}, before);
  const same = snap(views, {}, before);
  assert.equal(same.tree, '');
  assert.equal(same.unchanged, true);
  const changed = snap(views, {}, before.replace('Cancel', 'Done'));
  assert.equal(changed.tree, '  - button "Done" [ref=c]');
  assert.equal(changed.delta, true);
  assert.equal(changed.removed, 1);
  assert.equal(changed.refs, 1);
  assert.equal(same.refs, 0);
});

test('diff requires matching options and URL; compact false or diff false forces full response', () => {
  const views = new Views();
  const tree = '- main [ref=a]\n  - button "Save" [ref=b]';
  snap(views, { scope: 'main' }, tree);
  assert.equal(snap(views, { scope: 'footer' }, tree).tree, tree);
  assert.equal(snap(views, { scope: 'main' }, tree, 'https://b.test/').tree, tree);
  const full = views.prepare('snapshot', page({ scope: 'main', diff: false }));
  assert.equal(views.finish('snapshot', full, { url: 'https://b.test/', tree, sideEffect: 'none' }).tree, tree);
  const nonCompact = views.prepare('snapshot', page({ compact: false }));
  assert.equal(nonCompact.compact, false);
  assert.equal(views.finish('snapshot', nonCompact, { url: 'https://a.test/', tree, sideEffect: 'none' }).tree, tree);
});

test('automatic action observation reuses prior compact view; explicit observe remains complete', () => {
  const views = new Views();
  const before = '- main [ref=a]\n  - button "Save" [ref=b]\n  - button "Cancel" [ref=c]';
  snap(views, { scopeRef: 'a', maxChars: 900 }, before);
  const skip = views.prepare('click', page({ selector: '#save', seq: 1, observe:false }));
  assert.equal(skip.observe, false);
  const only = views.prepare('click',page({selector:'#save',seq:1,observe:'target'}));
  assert.equal(only.observe,'target');
  const feedback = {semantic:[{depth:0,pressed:true}]};
  const received = views.finish('click',only,{sideEffect:'applied',feedback});
  assert.deepEqual(received.feedback,feedback);
  assert.equal(received.after,undefined);
  assert.equal(views.finish('click', skip, { sideEffect:'applied' }).after, undefined);
  const click = views.prepare('click', page({ selector: '#save', seq: 2 }));
  assert.deepEqual(click.observe, { compact: true, maxChars: 900, scopeRef: 'a' });
  const next = before.replace('Cancel', 'Done');
  const result = views.finish('click', click, { sideEffect: 'applied', observed: true, after: { url: 'https://a.test/', tree: next } });
  assert.equal(result.sideEffect, 'applied');
  assert.equal(result.after.tree, '  - button "Done" [ref=c]');
  assert.equal(result.after.delta, true);
  const explicit = views.prepare('click', page({ selector: '#save', seq: 3, observe: { scope: 'main' } }));
  const complete = views.finish('click', explicit, { sideEffect: 'applied', observed: true, after: { url: 'https://a.test/', tree: next } });
  assert.equal(complete.after.tree, next);
  assert.equal(complete.after.delta, undefined);
});

test('navigation, close and release clear the relevant cached pages; capacity is bounded', () => {
  const views = new Views();
  const tree = '- main [ref=a]';
  snap(views, {}, tree);
  views.prepare('navigate', page());
  assert.equal(snap(views, {}, tree).tree, tree);
  views.prepare('closeTab', page());
  assert.equal(snap(views, {}, tree).tree, tree);
  for (let i = 0; i < 33; i++) snap(views, { sessionId: 'many', pageId: String(i) }, tree);
  assert.equal(snap(views, { sessionId: 'many', pageId: '0' }, tree).tree, tree);
  views.prepare('release', { sessionId: 'many' });
  assert.equal(snap(views, { sessionId: 'many', pageId: '32' }, tree).tree, tree);
  views.clear();
  assert.equal(snap(views, {}, tree).tree, tree);
});

test('failed reads and action side-effect semantics pass through untouched', () => {
  const views = new Views();
  const p = views.prepare('snapshot', page());
  const error = { sideEffect: 'none', error: 'scope_not_found' };
  assert.deepEqual(views.finish('snapshot', p, error), error);
  const action = views.prepare('click', page({ selector: '#x', seq: 1 }));
  const failure = { sideEffect: 'possible', error: 'outcome_unknown', observed: false, observationError: 'observation_timeout' };
  assert.deepEqual(views.finish('click', action, failure), failure);
});

test('short document refs round-trip within a grant and are never reassigned', () => {
  const views = new Views();
  const id = 't' + 'a'.repeat(32) + 'e17';
  const tree = '- textbox "Email" [ref=' + id + ']';
  assert.equal(snap(views, {}, tree).tree, '- textbox "Email" [ref=d1e17]');
  assert.equal(views.prepare('snapshot', page({ scopeRef: 'd1e17' })).scopeRef, id);
  assert.equal(views.prepare('fill', page({ ref:'d1e17' })).ref, id);
  assert.equal(views.prepare('click', page({ observe: { scopeRef:'d1e17' } })).observe.scopeRef, id);
  assert.throws(() => views.prepare('locate', page({ pageId:'other', ref:'d1e17' })), /ref_stale/);
  const result = views.finish('locate', page(), { candidates: [{ ref:id, context:{ref:id} }] });
  assert.equal(result.candidates[0].context.ref,'d1e17');
  views.prepare('trace', { op:'resume' });
  assert.equal(snap(views, {}, tree).tree, '- textbox "Email" [ref=d1e17]');
  views.clear();
  assert.throws(() => views.prepare('click', page({ ref:'d1e17' })), /ref_stale/);
  assert.equal(snap(views, {}, tree).tree, '- textbox "Email" [ref=d2e17]');
});

test('line deltas represent a deletion without sending the unchanged surroundings', () => {
  const views = new Views();
  snap(views, {}, 'A\nB\nC');
  const delta = snap(views, {}, 'A\nC');
  assert.equal(delta.delta,true);
  assert.equal(delta.line,2);
  assert.equal(delta.removed,1);
  assert.equal(delta.tree,'');
});

test('equal match arrays use a common text delta and literal pipes provide recovery guidance', () => {
  const v = new Views();
  snap(v,{match:['Blue','Green']},'- button "Blue"');
  assert.equal(snap(v,{match:['Blue','Green']},'- button "Blue"').unchanged,true);
  assert.equal(snap(v,{match:['Red','Green']},'- button "Blue"').unchanged,undefined);
  assert.match(snap(v,{match:'Blue|Green'},'').hint,/literal/);
  assert.equal(snap(v,{match:'Blue|Green'},'- button "Blue|Green"').hint,undefined);
});
