import test from 'node:test';
import assert from 'node:assert/strict';
import { Finder } from '../dist/locator.js';
import { chromium } from 'playwright-core';
import { Refs } from '../dist/refs.js';

let browser, page;
test.before(async () => {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage();
});
test.after(async () => { await browser?.close(); });

async function portable(html, desc) {
  await page.setContent(html);
  const loc = page.locator('button, input').first();
  const ref = await Refs.issue(loc);
  return Finder.portable(await Refs.loc(page,ref), { ...desc, ref });
}

test('portable locator prefers an exact, unique role and name', async () => {
  assert.deepEqual(await portable('<button id="save">Save</button>', { role: 'button', name: 'Save' }), { role: 'button', name: 'Save' });
});

test('portable locator uses stable CSS attributes when role lookup is unavailable', async () => {
  assert.deepEqual(await portable('<button data-testid="save"></button>', { role: 'button' }), { selector: '[data-testid="save"]' });
});

test('duplicate role names fall back to a verified unique selector', async () => {
  assert.deepEqual(await portable('<button id="delete-1">Delete</button><button id="delete-2">Delete</button>', { role: 'button', name: 'Delete' }), { selector: '[id="delete-1"]' });
});

test('input values are never used as portable names or selectors', async () => {
  assert.equal(await portable('<input value="private@example.test">', { role: 'textbox', name: 'private@example.test' }), undefined);
});

test('named form controls use their stable name attribute without exposing their value', async () => {
  assert.deepEqual(await portable('<input name="email" value="secret">', { role: 'textbox', name: 'secret' }), { selector: '[name="email"]' });
});
