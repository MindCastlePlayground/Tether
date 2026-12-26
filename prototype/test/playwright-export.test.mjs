import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaywrightExport } from '../dist/playwright-export.js';

const origin = 'https://example.test';

async function load(steps) {
  const source = PlaywrightExport.emit(steps, origin);
  return { source, module: await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`) };
}

function mockPage({ failAt, changeOriginAt } = {}) {
  const calls = [];
  let currentUrl = origin + '/start';
  const locator = kind => value => {
    calls.push([kind, value]);
    return {
      fill: async (input, options) => { calls.push(['fill', input, options]); if (failAt === calls.length) throw Error('private Playwright detail'); },
      click: async options => { calls.push(['click', options]); if (failAt === calls.length) throw Error('private Playwright detail'); },
      waitFor: async options => { calls.push(['wait', options]); if (failAt === calls.length) throw Error('private Playwright detail'); },
      innerText: async options => { calls.push(['read', options]); if (failAt === calls.length) throw Error('private Playwright detail'); return 'visible result'; },
    };
  };
  return {
    calls,
    page: {
      url: () => { if (changeOriginAt === calls.length) return 'https://elsewhere.test/'; return currentUrl; },
      getByRole: (role, options) => { calls.push(['role', role, options]); return locator('role-target')(role); },
      getByLabel: (label, options) => { calls.push(['label', label, options]); return locator('label-target')(label); },
      getByText: (text, options) => { calls.push(['text', text, options]); return locator('text-target')(text); },
      locator: selector => locator('selector')(selector),
    },
  };
}

test('emits portable module with safely encoded values and validates inputs before actions', async () => {
  const secretLike = 'quote " slash \\ newline\n${process.env.NOPE}';
  const steps = [{ op: 'fill', label: secretLike, input: 'account' }];
  const { source, module } = await load(steps);
  assert.equal(source.includes(secretLike), false);
  assert.match(source, /export async function run\(page, inputs = \{\}\)/);
  const { page, calls } = mockPage();
  await assert.rejects(module.run(page, { account: new String('bad') }), /input is missing or invalid/);
  assert.deepEqual(calls, []);
  await module.run(page, { account: 'runtime-only-value' });
  assert.deepEqual(calls.slice(0, 3), [
    ['label', secretLike, { exact: true }],
    ['label-target', secretLike],
    ['fill', 'runtime-only-value', { timeout: 5000 }],
  ]);
});

test('runs locator operations in order and returns read values', async () => {
  const { module } = await load([
    { op: 'click', role: 'button', name: 'Save' },
    { op: 'wait', text: 'Complete' },
    { op: 'read', selector: '[data-result]', as: 'status' },
  ]);
  const { page, calls } = mockPage();
  assert.deepEqual(await module.run(page), { status: 'visible result' });
  assert.deepEqual(calls.filter(call => ['click', 'wait', 'read'].includes(call[0])).map(call => call[0]), ['click', 'wait', 'read']);
  assert.deepEqual(calls[0], ['role', 'button', { name: 'Save', exact: true }]);
  assert.deepEqual(calls[3], ['text', 'Complete', { exact: true }]);
  assert.deepEqual(calls[6], ['selector', '[data-result]']);
});

test('stops on the first failed step without exposing the underlying error', async () => {
  const { module } = await load([
    { op: 'click', selector: '#first' },
    { op: 'click', selector: '#second' },
    { op: 'click', selector: '#third' },
  ]);
  const { page, calls } = mockPage({ failAt: 4 });
  await assert.rejects(module.run(page), error => {
    assert.equal(error.message, 'Task failed at step 2');
    assert.equal(error.message.includes('private'), false);
    return true;
  });
  assert.equal(calls.filter(call => call[0] === 'click').length, 2);
});

test('checks origin before operations and stops on cross-origin pages', async () => {
  const { module } = await load([{ op: 'click', selector: '#first' }]);
  const { page, calls } = mockPage({ changeOriginAt: 0 });
  await assert.rejects(module.run(page), /Task failed at step 1/);
  assert.equal(calls.length, 0);
});
