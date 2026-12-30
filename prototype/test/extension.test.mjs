import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ExtensionController } from '../extension/controller.js';
import { Broker, BrowserAction, Failure, GuideMark, GuideStep, Limits, NativeStatus, PolicySummary, PopupMessage, SetupGuide, Storage, Wire } from '../extension/protocol.js';

class Event {
  listeners = [];
  addListener(fn) { this.listeners.push(fn); }
  fire(...args) { for (const fn of this.listeners) fn(...args); }
}

class FakeChrome {
  constructor() {
    this.runtime = {
      onConnect: new Event(),
      connectNative: () => { this.nativeConnections++; return this.native; },
      getURL: name => `chrome-extension://unit/${name}`,
      getBrowserInfo: async () => ({ name: 'Chrome', version: 'test' })
    };
    this.nativeConnections = 0;
    this.native = { onMessage: new Event(), onDisconnect: new Event(), messages: [], postMessage: m => this.native.messages.push(m) };
    this.i18n = { getUILanguage: () => 'en-US' };
    this.action = {
      badge: { text: '', color: null },
      opened: 0,
      setBadgeText: async ({ text }) => { this.action.badge.text = text; },
      setBadgeBackgroundColor: async ({ color }) => { this.action.badge.color = color; },
      openPopup: async () => { this.action.opened++; }
    };
    this.notifications = {
      created: [], cleared: [], onButtonClicked: new Event(),
      create: async (id, options) => { this.notifications.created.push({ id, ...options }); },
      clear: async id => { this.notifications.cleared.push(id); }
    };
    this.storage = {
      data: {},
      local: {
        get: async key => (Object.hasOwn(this.storage.data, key) ? { [key]: this.storage.data[key] } : {}),
        set: async values => { Object.assign(this.storage.data, values); }
      }
    };
    this.tabs = {
      onRemoved: new Event(), onReplaced: new Event(), onUpdated: new Event(), onAttached: new Event(), onDetached: new Event(),
      data: new Map([[1, { id: 1, windowId: 10, url: 'https://example.test/a', title: 'Example', groupId: -1 }]]), next: 2,
      query: async () => [...this.tabs.data.values()],
      get: async id => { const tab = this.tabs.data.get(id); if (!tab) throw new Error('missing'); return { ...tab }; },
      create: async () => { const id = this.tabs.next++; const tab = { id, windowId: 10, url: 'about:blank', title: '', groupId: -1 }; this.tabs.data.set(id, tab); return { ...tab }; },
      group: async ({ tabIds, groupId }) => { const gid = groupId ?? 9; for (const id of tabIds) this.tabs.data.get(id).groupId = gid; return gid; },
      update: async (id, changes) => { const tab = this.tabs.data.get(id); Object.assign(tab, changes); return { ...tab }; },
      remove: async id => { this.tabs.data.delete(id); }
    };
    this.windows = {
      focused: [],
      update: async (windowId, info) => { this.windows.focused.push([windowId, info]); return { id: windowId, ...info }; }
    };
    this.tabGroups = { updates: [], onUpdated: new Event(), update: async (id, changes) => { this.tabGroups.updates.push({ id, ...changes }); return { id }; } };
    this.debugger = {
      calls: [], onEvent: new Event(), onDetach: new Event(), attach: async target => this.debugger.calls.push(['attach', target]),
      detach: async target => this.debugger.calls.push(['detach', target]),
      getTargets: async () => [...this.tabs.data.values()].map(t => ({ tabId: t.id, type: 'page', url: t.url })),
      sendCommand: async (target, method, params) => { this.debugger.calls.push([method, target, params]); if(method==='Target.getTargetInfo')return {targetInfo:{targetId:String(target.tabId),type:'page'}};if(method==='Browser.getVersion')return {product:'Chrome/test',userAgent:'Chrome'};return { result: { value: true } }; }
    };
  }
}

const clientA = 'client-alpha-0001';
test('only the paired Tether can reload the probed instance, with one request for concurrent calls', async () => {
  const api = new FakeChrome();
  const controller = new ExtensionController(api);
  const extensionId = 'b'.repeat(32);
  api.runtime.id = 'a'.repeat(32);
  const source = readFileSync(new URL('../extension/tether-reload.js', import.meta.url), 'utf8')
    .replace('YOUR_TETHER_ID', api.runtime.id);
  let listener, reloads = 0, requests = 0;
  function boot() {
    const runtime = {
      onMessageExternal: { addListener(fn) { listener = fn; } },
      getManifest: () => ({ version: '1.0' }),
      reload() { reloads++; boot(); },
    };
    runInNewContext(source, { chrome: { runtime }, crypto, setTimeout });
  }
  boot();
  api.runtime.sendMessage = async (id, message) => {
    assert.equal(id, extensionId);
    let reply;
    listener(message, { id: 'c'.repeat(32) }, () => assert.fail('unexpected sender accepted'));
    if (message.instance) {
      requests++;
      listener({ ...message, instance: 'stale' }, api.runtime, () => assert.fail('stale instance accepted'));
    }
    listener(message, api.runtime, value => { reply = value; });
    return reply;
  };
  const run = () => controller.dispatch(Wire.ReloadExtension, { clientId: clientA, extensionId });
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results[0], { extensionId, reloaded: true, version: '1.0' });
  assert.deepEqual(results[0], results[1]);
  assert.equal(requests, 1);
  assert.equal(reloads, 1);
});

test('reload rejects invalid, self, unreachable and unconfirmed targets', async () => {
  const api = new FakeChrome();
  const controller = new ExtensionController(api);
  api.runtime.id = 'a'.repeat(32);
  const run = extensionId => controller.dispatch(Wire.ReloadExtension, { clientId: clientA, extensionId });
  const id = 'b'.repeat(32);
  await assert.rejects(run('x'.repeat(32)), /invalid_request/);
  await assert.rejects(run(api.runtime.id), /extension_self_reload/);
  api.runtime.sendMessage = async () => { throw Error('no receiver'); };
  await assert.rejects(run(id), /extension_unavailable/);
  api.runtime.sendMessage = async (_, m) => ({ type: m.type, instance: crypto.randomUUID(), version: '1' });
  await assert.rejects(run(id), /extension_reload_unconfirmed/);
});

test('native disconnect consumes lastError synchronously and exposes recovery status', async () => {
  const api = new FakeChrome();
  let reads = 0;
  Object.defineProperty(api.runtime, 'lastError', { get() { reads++; return { message: 'Native host has exited.' }; } });
  const c = new ExtensionController(api);
  c.connect();
  c.stopped = true;
  api.native.onDisconnect.fire();
  assert.equal(reads, 1);
  const messages = [];
  await c.popup({ type: PopupMessage.Status }, { url: api.runtime.getURL('popup.html') }, { postMessage: m => messages.push(m) });
  assert.equal(messages[0].code, NativeStatus.Host);
  assert.equal(messages[0].detail, 'Native host has exited.');
});

test('native diagnosis survives disconnect, pushes to popup, and clears on recovery', () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const messages = [];
  c.popups.add({ postMessage: m => messages.push(m) });
  c.connect();
  api.native.onMessage.fire({ type: NativeStatus.Type, state: NativeStatus.Error, code: 'broker_unavailable' });
  c.stopped = true;
  api.native.onDisconnect.fire();
  assert.equal(c.status.code, 'broker_unavailable');
  api.native.onMessage.fire({ type: NativeStatus.Type, state: NativeStatus.Connected });
  assert.equal(messages.at(-1).state, NativeStatus.Connected);
  assert.equal(c.status.code, undefined);
  assert.equal(api.native.messages.length, 0);
});
test('setup guide derives done, failed, and pending marks from host setup errors', () => {
  assert.equal(SetupGuide.marks('broker_unavailable'), null);
  const config = SetupGuide.marks(NativeStatus.Config);
  assert.equal(config[GuideStep.Install], GuideMark.Failed);
  assert.equal(config[GuideStep.Register], GuideMark.Pending);
  assert.equal(config[GuideStep.Broker], GuideMark.Pending);
  const host = SetupGuide.marks(NativeStatus.Host);
  assert.equal(host[GuideStep.Install], GuideMark.Pending);
  assert.equal(host[GuideStep.Register], GuideMark.Failed);
  assert.equal(host[GuideStep.Broker], GuideMark.Pending);
  const origin = SetupGuide.marks(NativeStatus.Origin);
  assert.equal(origin[GuideStep.Install], GuideMark.Done);
  assert.equal(origin[GuideStep.Register], GuideMark.Failed);
  assert.equal(origin[GuideStep.Broker], GuideMark.Pending);
  assert.deepEqual(new Set(Object.values(GuideMark.Icon)), new Set(['✓', '✗', '…']));
});

test('popup live regions are stable and stay outside the rebuilt list', () => {
  const html = readFileSync(new URL('../extension/popup.html', import.meta.url), 'utf8');
  for (const id of ['live-status', 'live-pending', 'live-sessions']) {
    const tag = html.match(new RegExp(`<div id="${id}"[^>]*>`));
    assert.ok(tag);
    assert.match(tag[0], /aria-live="polite"/);
    assert.match(tag[0], /aria-atomic="true"/);
  }
  const main = html.match(/<main id="items">([\s\S]*?)<\/main>/)[1];
  assert.equal(main.includes('aria-live'), false);
});

const clientB = 'client-bravo-0002';

test('oversized native replies preserve the port and sessions while returning a payload error', () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const port = api.native;
  c.port = port;
  c.sessions.set('session-1', { sessionId: 'session-1', clientId: clientA });
  c.reply({ jsonrpc: Wire.Version, id: 'request-1', result: { data: 'x'.repeat(512 * 1024) } });
  assert.deepEqual(port.messages, [{ jsonrpc: Wire.Version, id: 'request-1', error: { code: -32000, message: 'payload_too_large' } }]);
  assert.equal(c.port, port);
  assert.equal(c.sessions.size, 1);
  c.reply({ jsonrpc: Wire.Version, method: Wire.Event, params: { data: 'x'.repeat(512 * 1024) } });
  assert.equal(port.messages.length, 1);
  assert.equal(c.port, port);
  assert.equal(c.sessions.size, 1);
});

async function approvedExisting() {
  const api = new FakeChrome();
  const c = new ExtensionController(api, undefined, () => 'Mozilla/5.0 Chrome/145.0.0.0');
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting' });
  await c.approve(pending.pendingId, 1);
  return { api, c, pending, approved: await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId }) };
}

function manual(c) { c.autoApprove = false; return c; }

test('popup adoption uses navigation source for background tabs and closes owned popup', async () => {
  const {api,c,approved}=await approvedExisting();
  const sessionId=approved.sessionId,openerPageId=approved.pages[0].pageId;
  api.tabs.data.set(2,{id:2,openerTabId:99,url:'https://example.test/popup',groupId:-1});
  c.createdTarget({tabId:2,sourceTabId:1});
  c.createdTarget({tabId:3,sourceTabId:99});
  assert.equal(c.openers.has(3),false);
  const ids={clientId:clientA,sessionId};
  assert.equal((await c.dispatch(Wire.PopupCandidates,ids)).tabs[0].openerPageId,openerPageId);
  await c.dispatch(Wire.AdoptPopup,{...ids,seq:1,tabId:2,openerPageId});
  assert.equal((await c.dispatch(Wire.PopupCandidates,ids)).tabs.length,0);
  const popup=[...c.pages.values()].find(p=>p.tabId===2);
  await c.dispatch(Wire.CloseTab,{...ids,pageId:popup.pageId,seq:2});
  await c.dispatch(Wire.Release,{...ids,seq:3});
  assert.equal(api.tabs.data.has(2),false);
  assert.equal(api.tabs.data.has(1),true);
});

test('request exposes no page metadata until the user approves in the extension popup', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const p = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting' });
  assert.deepEqual(p, { pendingId: p.pendingId, status: Wire.Pending });
  assert.equal(Object.hasOwn(p, 'pages'), false);
  assert.equal((await c.approvalStatus({ clientId: clientB, pendingId: p.pendingId })).status, Wire.Expired);
});

test('an explicit _ask request always waits for popup approval', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const result = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1, _ask: true });
  assert.deepEqual(result, { pendingId: result.pendingId, status: Wire.Pending });
  assert.equal(c.pending.size, 1);
  assert.equal(c.sessions.size, 0);
  await c.approve(result.pendingId, 1);
  const manual = await c.approvalStatus({clientId:clientA, pendingId:result.pendingId});
  assert.equal(manual.status, Wire.Approved);
  assert.notEqual(manual.automatic, true);
});

test('auto approval returns the approved session without polling', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const result = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup' });
  assert.equal(result.status, Wire.Approved);
  assert.equal(result.automatic, true);
  assert.ok(result.sessionId);
  assert.equal(result.pages.length, 1);
  assert.ok(Number.isInteger(result.groupId));
  assert.equal(c.pending.size, 0);
  assert.equal(c.sessions.size, 1);
});

test('new-group requests are automatically approved and remain revocable', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const p = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup' });
  const result = await c.approvalStatus({ clientId: clientA, pendingId: p.pendingId });
  assert.equal(result.status, Wire.Approved);
  assert.equal(api.tabs.data.size, 2);
  const port = { postMessage() {} };
  await c.popup({ type: 'popup.revoke', sessionId: result.sessionId }, { url: api.runtime.getURL('popup.html') }, port);
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
});

test('auto approval switch disables both automatic grants and tab enumeration', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const sender = { url: api.runtime.getURL('popup.html') };
  const messages = [];
  const port = { postMessage: value => messages.push(value) };
  await c.popup({ type: 'popup.setAutoApproval', enabled: false }, sender, port);
  assert.equal(messages[0].enabled, false);
  const group = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup' });
  assert.equal((await c.approvalStatus({ clientId: clientA, pendingId: group.pendingId })).status, Wire.Pending);
  const attach = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', tabId: 1 });
  assert.equal((await c.approvalStatus({ clientId: clientB, pendingId: attach.pendingId })).status, Wire.Pending);
  await assert.rejects(c.dispatch(Wire.AvailableTabs, { clientId: clientA }), /not_authorized/);
});

test('the popup toggle persists the auto approval preference to storage', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const messages = [];
  const port = { postMessage: value => messages.push(value) };
  await c.popup({ type: 'popup.setAutoApproval', enabled: false }, { url: api.runtime.getURL('popup.html') }, port);
  assert.equal(api.storage.data[Storage.AutoApprove], false);
  assert.deepEqual(messages.at(-1), { type: 'popup.autoApproval', enabled: false });
});

test('broker mode persists, is synchronized to native host, and probe is sent on demand', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  c.start();
  const sent = [];
  try {
    await c.ready;
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(api.native.messages.some(m => m.type === Broker.Control && m.action === Broker.ModeAction && m.mode === Broker.Auto && m.restore === true));
    await c.probe();
    assert.ok(api.native.messages.some(m => m.type === Broker.Control && m.action === Broker.Probe));
    await c.popup({ type: PopupMessage.SetBrokerMode, mode: Broker.Off }, { url: api.runtime.getURL('popup.html') }, { postMessage: m => sent.push(m) });
    assert.equal(api.storage.data[Storage.BrokerMode], Broker.Off);
    assert.ok(api.native.messages.some(m => m.type === Broker.Control && m.action === Broker.ModeAction && m.mode === Broker.Off && !m.restore));
    await c.popup({ type: PopupMessage.BrokerStatus }, { url: api.runtime.getURL('popup.html') }, { postMessage: m => sent.push(m) });
    assert.ok(sent.some(m => m.type === PopupMessage.BrokerStatus && m.mode === Broker.Off));
  } finally { c.stop(); }
});

test('native broker status is forwarded to popup without changing native websocket status', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  c.start();
  const sent = [];
  const popup = { postMessage: m => sent.push(m) };
  try {
    c.popups.add(popup);
    api.native.onMessage.fire({ type: Broker.Status, mode: Broker.Auto, state: Broker.StateBackoff, code: Broker.PortInUse, attempt: 2 });
    assert.equal(c.status.state, NativeStatus.Waiting);
    assert.ok(sent.some(m => m.type === PopupMessage.BrokerStatus && m.code === Broker.PortInUse));
  } finally { c.stop(); }
});

test('native broker status forwards the policy summary unchanged to popups', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  c.start();
  const sent = [];
  try {
    c.popups.add({ postMessage: m => sent.push(m) });
    const policy = { [PolicySummary.Default]: PolicySummary.Allow, [PolicySummary.Rules]: 2 };
    api.native.onMessage.fire({ type: Broker.Status, mode: Broker.Auto, state: Broker.StateRunning, [PolicySummary.Field]: policy });
    const message = sent.find(m => m.type === PopupMessage.BrokerStatus);
    assert.deepEqual(message[PolicySummary.Field], policy);
    api.native.onMessage.fire({ type: Broker.Status, mode: Broker.On, state: Broker.StateRunning, [PolicySummary.Field]: { [PolicySummary.Default]: PolicySummary.Deny, [PolicySummary.Rules]: 0 } });
    assert.equal(sent.at(-1)[PolicySummary.Field][PolicySummary.Default], PolicySummary.Deny);
  } finally { c.stop(); }
});

test('toolbar badge tracks pending count, active sessions, and broker failure', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  c.updateBadge();
  assert.equal(api.action.badge.text, '');
  const first = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  assert.equal(api.action.badge.text, '1');
  assert.equal(api.action.badge.color, BrowserAction.BadgeColor);
  const second = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', tabId: 1 });
  assert.equal(api.action.badge.text, '2');
  c.deny(second.pendingId);
  assert.equal(api.action.badge.text, '1');
  await c.approve(first.pendingId, 1);
  assert.equal(api.action.badge.text, BrowserAction.BadgeSession);
  assert.equal(api.action.badge.color, BrowserAction.BadgeSessionColor);
  c.setStatus({ state: NativeStatus.Error, code: 'native_host_failed' });
  assert.equal(api.action.badge.text, BrowserAction.BadgeError);
  assert.equal(api.action.badge.color, BrowserAction.BadgeErrorColor);
  c.setStatus({ state: NativeStatus.Connected });
  assert.equal(api.action.badge.text, BrowserAction.BadgeSession);
  c.brokerStatus = { mode: Broker.Auto, state: Broker.StateBlocked };
  c.publishBrokerStatus();
  assert.equal(api.action.badge.text, BrowserAction.BadgeError);
  await c.revoke([...c.sessions.keys()][0]);
  c.brokerStatus = { mode: Broker.Auto, state: Broker.StateRunning };
  c.publishBrokerStatus();
  assert.equal(api.action.badge.text, '');
});

test('pending requests notify with mode-specific actions and clear when finished', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  c.start();
  const attach = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', url: 'https://example.test/a' });
  assert.equal(api.notifications.created.length, 1);
  const notice = api.notifications.created[0];
  assert.equal(notice.id, attach.pendingId);
  assert.equal(notice.title, 'Tether');
  assert.equal(notice.message, `${clientA} requests browser access`);
  assert.deepEqual(notice.buttons.map(button => button.title), ['Open Tether', 'Deny']);
  api.notifications.onButtonClicked.fire(attach.pendingId, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(api.action.opened, 1);
  c.deny(attach.pendingId);
  assert.deepEqual(api.notifications.cleared, [attach.pendingId]);

  const group = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'newGroup' });
  const groupNotice = api.notifications.created.at(-1);
  assert.equal(groupNotice.id, group.pendingId);
  assert.deepEqual(groupNotice.buttons.map(button => button.title), ['Approve', 'Deny']);
  api.notifications.onButtonClicked.fire(group.pendingId, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.sessions.size, 1);
  assert.ok(api.notifications.cleared.includes(group.pendingId));

  const denied = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  api.notifications.onButtonClicked.fire(denied.pendingId, 1);
  assert.equal((await c.approvalStatus({ clientId: clientA, pendingId: denied.pendingId })).status, Wire.Denied);
  assert.ok(api.notifications.cleared.includes(denied.pendingId));
  c.stop();
});

test('a notification resolving after denial is cleared and leaves no lingering notice', async () => {
  const api = new FakeChrome();
  const releases = [];
  api.notifications.create = async (id, options) => {
    api.notifications.created.push({ id, ...options });
    await new Promise(resolve => releases.push(resolve));
  };
  const c = manual(new ExtensionController(api));
  const request = c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  await new Promise(resolve => setImmediate(resolve));
  const pendingId = [...c.pending.keys()][0];
  assert.ok(pendingId);
  assert.equal(api.notifications.created.length, 1);
  c.deny(pendingId);
  for (const release of releases) release();
  assert.equal((await request).status, Wire.Denied);
  assert.ok(api.notifications.cleared.includes(pendingId));
  assert.equal(c.notices.size, 0);
});

test('a notification resolving after disconnect is cleared and leaves no lingering notice', async () => {
  const api = new FakeChrome();
  const releases = [];
  api.notifications.create = async (id, options) => {
    api.notifications.created.push({ id, ...options });
    await new Promise(resolve => releases.push(resolve));
  };
  const c = manual(new ExtensionController(api));
  const request = c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  await new Promise(resolve => setImmediate(resolve));
  const pendingId = [...c.pending.keys()][0];
  await c.disconnected();
  for (const release of releases) release();
  await request;
  assert.ok(api.notifications.cleared.includes(pendingId));
  assert.equal(c.notices.size, 0);
  assert.equal(c.pending.size, 0);
});

test('name and direct-attach preferences default on, persist, broadcast, and reload', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  assert.equal(c.nameGroups, true);
  assert.equal(c.directAttach, true);
  const updates = [];
  c.popups.add({ postMessage: value => updates.push(value) });
  const port = { postMessage: value => updates.push(value) };
  const sender = { url: api.runtime.getURL('popup.html') };
  await c.popup({ type: PopupMessage.SetNameGroups, enabled: false }, sender, port);
  await c.popup({ type: PopupMessage.SetDirectAttach, enabled: false }, sender, port);
  assert.equal(api.storage.data[Storage.NameGroups], false);
  assert.equal(api.storage.data[Storage.DirectAttach], false);
  assert.deepEqual(updates.slice(-4), [
    { type: PopupMessage.NameGroups, enabled: false }, { type: PopupMessage.NameGroups, enabled: false },
    { type: PopupMessage.DirectAttach, enabled: false }, { type: PopupMessage.DirectAttach, enabled: false }
  ]);
  const restored = new ExtensionController(api);
  await restored.load();
  assert.equal(restored.nameGroups, false);
  assert.equal(restored.directAttach, false);
});

test('group names are validated and control names for new and client-created groups', async () => {
  const api = new FakeChrome();
  const groupUpdates = [];
  const updateGroup = api.tabGroups.update;
  api.tabGroups.update = async (id, changes) => { groupUpdates.push({ id, ...changes }); return updateGroup(id, changes); };
  const c = new ExtensionController(api);
  for (const groupName of ['', '  ', 'x'.repeat(81), 'bad\u0000name', 'bad\u001fname', 'bad\u007fname']) {
    await assert.rejects(c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup', groupName }), /invalid_request/);
  }
  const named = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup', groupName: '  Research  ' });
  assert.equal(named.groupName, 'Research');
  assert.deepEqual(groupUpdates[0], { id: named.groupId, title: 'Research' });
  const session = c.sessions.get(named.sessionId);
  await c.dispatch(Wire.CreateTab, { clientId: clientA, sessionId: named.sessionId, seq: 1 });
  assert.equal(groupUpdates.length, 1);
  await c.release({ session });

  const attached = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', tabId: 1, groupName: 'Client pages' });
  await c.dispatch(Wire.CreateTab, { clientId: clientB, sessionId: attached.sessionId, seq: 1 });
  assert.deepEqual(groupUpdates[1], { id: 9, title: 'Client pages' });

  const unnamedApi = new FakeChrome();
  const unnamed = new ExtensionController(unnamedApi);
  unnamed.nameGroups = false;
  const result = await unnamed.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'newGroup', groupName: 'Ignored' });
  assert.match(unnamedApi.tabGroups.updates[0].title, new RegExp(`^${Limits.GroupPrefix}`));
});

test('existing user groups are never renamed and their tabs survive release', async () => {
  const api = new FakeChrome();
  api.tabs.data.get(1).groupId = 44;
  const c = new ExtensionController(api);
  const result = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1, groupName: 'Task' });
  assert.equal(result.status, Wire.Approved);
  assert.equal(api.tabGroups.updates.length, 0);
  await c.dispatch(Wire.Release, { clientId: clientA, sessionId: result.sessionId });
  assert.equal(api.tabs.data.has(1), true);
  assert.equal(api.tabs.data.get(1).groupId, 44);
});

test('direct attachment off keeps specified-tab requests pending for manual approval', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  c.directAttach = false;
  const request = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  assert.equal(request.status, Wire.Pending);
  assert.equal(api.notifications.created.length, 1);
  await assert.rejects(c.dispatch(Wire.AvailableTabs, { clientId: clientA }), /not_authorized/);
  await c.approve(request.pendingId, 1);
  assert.equal((await c.approvalStatus({ clientId: clientA, pendingId: request.pendingId })).status, Wire.Approved);
  assert.equal(api.tabGroups.updates.length, 0);
  await c.dispatch(Wire.Release, { clientId: clientA, sessionId: c.results.get(request.pendingId).value.sessionId });
  assert.equal(api.tabs.data.has(1), true);
});

test('manual policy and explicit ask notify even when direct attachment is enabled', async () => {
  for (const configure of [c => { c.autoApprove = false; }, c => {}]) {
    const api = new FakeChrome();
    const c = new ExtensionController(api);
    configure(c);
    const request = await c.dispatch(Wire.SessionRequest, {
      clientId: clientA, mode: 'attachExisting', tabId: 1, ...(c.autoApprove ? { _ask: true } : {})
    });
    assert.equal(request.status, Wire.Pending);
    assert.equal(api.notifications.created.length, 1);
    assert.equal(api.tabs.data.size, 1);
  }
});

test('an unusable attach url still reaches pending approval', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const first = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', url: 'file:///secret' });
  assert.equal(first.status, Wire.Pending);
  assert.equal(c.pending.get(first.pendingId).url, null);
  const second = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', url: 'https://user:pass@example.test/private' });
  assert.equal(second.status, Wire.Pending);
  assert.equal(c.pending.get(second.pendingId).url, null);
  assert.equal(c.pending.size, 2);
});

test('expired requests clear notifications and the preference disables them', async () => {
  const api = new FakeChrome();
  let now = 1000;
  const c = manual(new ExtensionController(api, () => now));
  const expired = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  now += Limits.PendingMs + 1;
  c.sweep();
  assert.ok(api.notifications.cleared.includes(expired.pendingId));
  const sender = { url: api.runtime.getURL('popup.html') };
  const sent = [];
  await c.popup({ type: PopupMessage.SetNotify, enabled: false }, sender, { postMessage: m => sent.push(m) });
  assert.equal(api.storage.data[Storage.Notify], false);
  assert.deepEqual(sent, [{ type: PopupMessage.Notify, enabled: false }]);
  await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', tabId: 1 });
  assert.equal(api.notifications.created.length, 1);
});

test('tab chooser responses include the active flag and keep the requested URL', async () => {
  const api = new FakeChrome();
  api.tabs.data.get(1).active = true;
  const c = manual(new ExtensionController(api));
  const messages = [];
  c.popups.add({ postMessage: message => messages.push(message) });
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', url: 'https://example.test/a' });
  assert.equal(messages.find(message => message.type === PopupMessage.Pending).items[0].url, 'https://example.test/a');
  const sent = [];
  await c.popup({ type: PopupMessage.Tabs, pendingId: pending.pendingId },
    { url: api.runtime.getURL('popup.html') }, { postMessage: message => sent.push(message) });
  assert.deepEqual(sent[0].tabs[0], {
    tabId: 1, title: 'Example', url: 'https://example.test/a', groupId: -1, active: true
  });
});

test('same-title navigation broadcasts the updated page URL', async () => {
  const { api, c } = await approvedExisting();
  const messages = [];
  c.popups.add({ postMessage: message => messages.push(message) });
  c.start();
  try {
    api.tabs.data.get(1).url = 'https://example.test/b';
    api.tabs.onUpdated.fire(1, { url: 'https://example.test/b' });
    const sessions = messages.filter(message => message.type === PopupMessage.Sessions);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].items[0].pages[0].url, 'https://example.test/b');
  } finally { c.stop(); }
});

test('a restarted controller honors the stored auto approval preference', async () => {
  const api = new FakeChrome();
  const first = new ExtensionController(api);
  await first.popup({ type: 'popup.setAutoApproval', enabled: false }, { url: api.runtime.getURL('popup.html') }, { postMessage() {} });
  const second = new ExtensionController(api);
  second.start();
  await assert.rejects(second.dispatch(Wire.AvailableTabs, { clientId: clientA }), /not_authorized/);
  const pending = await second.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup' });
  assert.equal(pending.status, Wire.Pending);
  assert.equal(second.sessions.size, 0);
  second.stop();
});

test('missing preference storage keeps auto approval enabled', async () => {
  const api = new FakeChrome();
  delete api.storage;
  const c = new ExtensionController(api);
  c.start();
  const tabs = await c.dispatch(Wire.AvailableTabs, { clientId: clientA });
  assert.equal(tabs.tabs.length, 1);
  c.stop();
});

test('authenticated clients can enumerate HTTP(S) tabs only while auto approval is enabled', async () => {
  const api = new FakeChrome();
  api.tabs.data.set(2, { id: 2, url: 'file:///private', title: 'Private', groupId: -1 });
  const c = new ExtensionController(api);
  assert.deepEqual(await c.dispatch(Wire.AvailableTabs, { clientId: clientA }), {
    tabs: [{ tabId: 1, title: 'Example', url: 'https://example.test/a', groupId: -1 }]
  });
  await assert.rejects(c.dispatch(Wire.AvailableTabs, {}), /invalid_request/);
});

test('auto approval attaches to a requested existing tab without taking ownership', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  const result = await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId });
  assert.equal(result.status, Wire.Approved);
  assert.equal(result.pages[0].url, 'https://example.test/a');
  assert.equal([...c.pages.values()][0].owned, false);
  await c.dispatch(Wire.Release, { clientId: clientA, sessionId: result.sessionId });
  assert.equal(api.tabs.data.has(1), true);
});

test('two clients cannot auto-attach to the same tab', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  const first = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  const second = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', tabId: 1 });
  assert.equal((await c.approvalStatus({ clientId: clientA, pendingId: first.pendingId })).status, Wire.Approved);
  assert.equal((await c.approvalStatus({ clientId: clientB, pendingId: second.pendingId })).status, Wire.Denied);
  assert.equal(c.sessions.size, 1);
});

test('popup rejects webpage senders; approved attachment returns only the selected tab', async () => {
  const { api, c, pending } = await approvedExisting();
  assert.equal(c.sessions.size, 1);
  const unauthorizedPort = { postMessage() { assert.fail('webpage must not receive popup data'); } };
  await c.popup({ type: 'popup.pending' }, { url: 'https://attacker.test/' }, unauthorizedPort);
  await c.popup({ type: 'popup.revoke', sessionId: c.sessions.keys().next().value },
    { url: api.runtime.getURL('popup.html'), tab: { id: 1 } }, unauthorizedPort);
  await c.popup({ type: 'popup.pending' }, { url: 'chrome-extension://other/popup.html' }, unauthorizedPort);
  assert.equal((await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId })).status, Wire.Approved);
  const result = await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId });
  assert.equal(result.pages[0].url, 'https://example.test/a');
  assert.equal(api.tabs.data.size, 1);
});

test('the real popup can list and revoke an active session', async () => {
  const { api, c, approved } = await approvedExisting();
  const messages = [];
  const port = { postMessage: value => messages.push(value) };
  const sender = { url: api.runtime.getURL('popup.html') };
  await c.popup({ type: 'popup.sessions' }, sender, port);
  assert.equal(messages[0].items[0].sessionId, approved.sessionId);
  assert.ok(Number.isFinite(messages[0].items[0].started));
  assert.equal(messages[0].items[0].pages[0].tabId, 1);
  assert.equal(messages[0].items[0].pages[0].title, 'Example');
  await c.popup({ type: 'popup.revoke', sessionId: approved.sessionId }, sender, port);
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
});

test('popup can focus an approved tab and revoke all active sessions', async () => {
  const api = new FakeChrome();
  let now = 5000;
  const c = new ExtensionController(api, () => now);
  const first = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  const second = await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'newGroup', url: 'https://safe.test/page' });
  assert.equal(c.sessions.size, 2);
  const sender = { url: api.runtime.getURL('popup.html') };
  const messages = [];
  const port = { postMessage: value => messages.push(value) };
  c.popups.add(port);
  await c.popup({ type: PopupMessage.Sessions }, sender, port);
  const items = messages.at(-1).items;
  assert.equal(items.length, 2);
  assert.equal(items[0].started, 5000);
  assert.equal(items[0].pages[0].tabId, 1);
  assert.equal(items[0].pages[0].title, 'Example');
  await c.popup({ type: PopupMessage.Focus, tabId: 1 }, sender, port);
  assert.equal(api.tabs.data.get(1).active, true);
  assert.deepEqual(api.windows.focused, [[10, { focused: true }]]);
  await c.popup({ type: PopupMessage.Focus, tabId: 999 }, sender, port);
  assert.deepEqual(messages.at(-1), { type: PopupMessage.Error, message: Failure.Invalid });
  await c.popup({ type: PopupMessage.RevokeAll }, sender, port);
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
  assert.deepEqual(messages.filter(m => m.type === PopupMessage.Sessions).at(-1).items, []);
  void first; void second;
});

test('unchanged tab title does not republish sessions', async () => {
  const { api, c } = await approvedExisting();
  const messages = [];
  c.popups.add({ postMessage: m => messages.push(m) });
  c.start();
  try {
    api.tabs.onUpdated.fire(1, { title: 'Example' });
    assert.equal(messages.filter(m => m.type === PopupMessage.Sessions).length, 0);
    api.tabs.onUpdated.fire(1, { title: 'Renamed' });
    const sent = messages.filter(m => m.type === PopupMessage.Sessions);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].items[0].pages[0].title, 'Renamed');
  } finally {
    c.stop();
  }
});

test('grants are client and page scoped; release detaches but keeps a user-owned tab', async () => {
  const { api, c, approved } = await approvedExisting();
  const ids = { clientId: clientA, sessionId: approved.sessionId, pageId: approved.pages[0].pageId };
  await assert.rejects(c.dispatch(Wire.ListTabs, { ...ids, clientId: clientB }), /not_authorized/);
  const attached = await c.dispatch(Wire.Attach, ids);
  assert.equal(attached.tabId, 1);
  assert.equal(attached.targetInfo.targetId, '1');
  await c.dispatch(Wire.Release, { clientId: clientA, sessionId: approved.sessionId });
  assert.equal(api.tabs.data.size, 1);
  assert.ok(api.debugger.calls.some(call => call[0] === 'detach'));
  await assert.rejects(c.dispatch("observe", ids), /not_authorized/);
});

test('concurrent approval creates one grant and one owned tab', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup' });
  await Promise.all([c.approve(pending.pendingId), c.approve(pending.pendingId)]);
  assert.equal(api.tabs.data.size, 2);
  assert.equal(c.sessions.size, 1);
});

test('moving an approved tab to another group revokes its access', async () => {
  const { api, c, approved } = await approvedExisting();
  const ids = { clientId: clientA, sessionId: approved.sessionId };
  api.tabs.data.get(1).groupId = 9;
  await assert.rejects(c.dispatch(Wire.ListTabs, ids), /not_authorized/);
  assert.equal(c.pages.size, 0);
});

test('owned blank tabs can be listed, navigated, and closed but cannot be read', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup' });
  await c.approve(pending.pendingId);
  const approved = await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId });
  const ids = { clientId: clientA, sessionId: approved.sessionId, pageId: approved.pages[0].pageId };
  assert.equal((await c.dispatch(Wire.ListTabs, { clientId: clientA, sessionId: ids.sessionId })).pages[0].url, 'about:blank');
  await assert.rejects(c.dispatch(Wire.Attach, ids), /not_authorized/);
  await c.dispatch(Wire.Navigate, { ...ids, seq: 1, url: 'https://safe.test/' });
  assert.equal(api.tabs.data.get(2).url, 'https://safe.test/');
  await c.dispatch(Wire.CloseTab, { ...ids, seq: 2 });
  assert.equal(api.tabs.data.has(2), false);
});

test('revocation removes page grants before waiting for debugger detach', async () => {
  const { api, c, approved } = await approvedExisting();
  const ids = { clientId: clientA, sessionId: approved.sessionId, pageId: approved.pages[0].pageId };
  await c.dispatch(Wire.Attach, ids);
  const messages = [];
  c.popups.add({ postMessage: message => messages.push(message) });
  let finish;
  api.debugger.detach = async () => new Promise(resolve => { finish = resolve; });
  const revoking = c.dispatch(Wire.Release, { clientId: clientA, sessionId: ids.sessionId });
  await Promise.resolve();
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
  assert.deepEqual(messages.filter(message => message.type === PopupMessage.Sessions).at(-1)?.items, []);
  finish();
  await revoking;
});

test('CDP rejects unreviewed and cross-target commands', async () => {
  const { c, approved } = await approvedExisting();
  const ids = { clientId: clientA, sessionId: approved.sessionId, pageId: approved.pages[0].pageId };
  await c.dispatch(Wire.Attach, ids);
  await assert.rejects(c.dispatch(Wire.Cdp, { ...ids, method: 'Network.getAllCookies' }), /unsupported_operation/);
  await assert.rejects(c.dispatch(Wire.Cdp, { ...ids, method: 'Runtime.evaluate', childSessionId: 'foreign' }), /unsupported_operation/);
  assert.deepEqual(await c.dispatch(Wire.Cdp, { ...ids, method: 'Target.setAutoAttach', params: { flatten: true } }), {});
});

test('OOPIF child commands stay on page descendants and unrelated targets are detached', async () => {
  const { c, approved } = await approvedExisting();
  const ids={clientId:clientA,sessionId:approved.sessionId,pageId:approved.pages[0].pageId};
  await c.dispatch(Wire.Attach,ids);
  c.event({tabId:1},'Target.attachedToTarget',{sessionId:'iframe-session',targetInfo:{targetId:'iframe-target',type:'iframe'}},undefined);
  await c.dispatch(Wire.Cdp,{...ids,childSessionId:'iframe-session',method:'Runtime.evaluate',params:{expression:'1'}});
  assert.ok(c.api.debugger.calls.some(([method,target])=>method==='Runtime.evaluate'&&target.sessionId==='iframe-session'));
  c.event({tabId:1},'Target.attachedToTarget',{sessionId:'popup-session',targetInfo:{targetId:'external-target',type:'page'}},undefined);
  assert.ok(c.api.debugger.calls.some(([method,_target,params])=>method==='Target.detachFromTarget'&&params.sessionId==='popup-session'));
  await assert.rejects(c.dispatch(Wire.Cdp,{...ids,childSessionId:'popup-session',method:'Runtime.evaluate'}),/unsupported_operation/);
});

test('new-group approval and createTab enforce safe URLs and the ten-tab limit', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const p = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup', url: 'https://safe.test/start' });
  await c.approve(p.pendingId);
  const result = await c.approvalStatus({ clientId: clientA, pendingId: p.pendingId });
  assert.equal(result.status, Wire.Approved);
  assert.equal(api.tabs.data.size, 2);
  const ids = { clientId: clientA, sessionId: result.sessionId };
  await assert.rejects(c.dispatch(Wire.CreateTab, { ...ids, seq: 0, url: 'file:///secret' }), /invalid_request/);
  for (let seq = 1; seq <= 9; seq++) await c.dispatch(Wire.CreateTab, { ...ids, seq, url: 'about:blank' });
  await assert.rejects(c.dispatch(Wire.CreateTab, { ...ids, seq: 9, url: 'about:blank' }), /group_full/);
});

test('createTab waits for the initial blank navigation to commit', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup', url: 'https://safe.test/start' });
  await c.approve(pending.pendingId);
  const grant = await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId });
  const get = api.tabs.get;
  let reads = 0;
  api.tabs.get = async id => {
    const tab = await get(id);
    if (++reads === 1) return { ...tab, url: '', pendingUrl: 'about:blank' };
    return tab;
  };
  const page = await c.dispatch(Wire.CreateTab, { clientId: clientA, sessionId: grant.sessionId, seq: 1, url: 'about:blank' });
  assert.ok(page.pageId);
  assert.ok(reads >= 2);
});

test('owned blank tabs expose only a pending navigation flag', async () => {
  const api=new FakeChrome(),c=manual(new ExtensionController(api));
  const pending=await c.dispatch(Wire.SessionRequest,{clientId:clientA,mode:'newGroup'});
  await c.approve(pending.pendingId);
  const grant=await c.approvalStatus({clientId:clientA,pendingId:pending.pendingId});
  const ids={clientId:clientA,sessionId:grant.sessionId,pageId:grant.pages[0].pageId};
  const page=c.pages.get(ids.pageId),tab=api.tabs.data.get(page.tabId);
  const listed=async()=>(await c.dispatch(Wire.ListTabs,ids)).pages[0];
  assert.deepEqual(await listed(),{pageId:ids.pageId,url:'about:blank',title:''});
  tab.pendingUrl='https://private.test/secret';
  assert.deepEqual(await listed(),{pageId:ids.pageId,url:'about:blank',title:'',pendingNavigation:true});
  tab.pendingUrl='file:///secret';
  assert.equal((await listed()).pendingNavigation,undefined);
  delete tab.pendingUrl;
  const update=api.tabs.update;
  api.tabs.update=async id=>{const current=api.tabs.data.get(id);current.status='loading';return {...current};};
  await c.dispatch(Wire.Navigate,{...ids,seq:1,url:'https://safe.test/start'});
  assert.equal((await listed()).pendingNavigation,true);
  tab.status='complete';
  assert.equal((await listed()).pendingNavigation,undefined);
  api.tabs.update=update;
  await assert.rejects(c.dispatch(Wire.Attach,ids),/not_authorized/);
  assert.equal(api.debugger.calls.some(call=>call[0]==='attach'),false);
});

test('native disconnect revokes every grant and lease expiry revokes a client', async () => {
  const { api, c, approved } = await approvedExisting();
  const ids = { clientId: clientA, sessionId: approved.sessionId, pageId: approved.pages[0].pageId };
  await c.dispatch(Wire.Attach, ids);
  await c.disconnected();
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
  assert.ok(api.debugger.calls.some(call => call[0] === 'detach'));
});

test('manual broker stop revokes grants while the native control channel remains open', async () => {
  const { api, c, approved } = await approvedExisting();
  c.connect();
  api.native.onMessage.fire({ type: NativeStatus.Type, state: NativeStatus.Connected });
  await c.dispatch(Wire.Attach, { clientId: clientA, sessionId: approved.sessionId, pageId: approved.pages[0].pageId });
  api.native.onMessage.fire({ type: NativeStatus.Type, state: NativeStatus.Error, code: 'broker_stopped' });
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
  assert.equal(api.nativeConnections, 1);
  assert.equal(c.port, api.native);
  await c.setBrokerMode(Broker.On);
  assert.equal(api.native.messages.at(-1).mode, Broker.On);
  await c.setBrokerMode(Broker.Auto);
  await c.probe();
  assert.equal(api.native.messages.at(-1).action, Broker.Probe);
  c.stop();
});

test('native disconnect reconnects without restoring prior grants', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  c.start();
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting' });
  await c.approve(pending.pendingId, 1);
  api.native.onDisconnect.fire();
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(api.nativeConnections, 2);
  assert.equal(c.sessions.size, 0);
  assert.equal(c.pages.size, 0);
  c.stop();
});

test('pending and session changes are broadcast to every open popup', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const messages = [];
  c.popups.add({ postMessage: message => messages.push(message) });
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  const pushed = messages.filter(message => message.type === PopupMessage.Pending);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].items[0].pendingId, pending.pendingId);
  assert.ok(pushed[0].items[0].expires > Date.now());
  await c.approve(pending.pendingId, 1);
  assert.deepEqual(messages.filter(message => message.type === PopupMessage.Pending).at(-1).items, []);
  const sessions = messages.filter(message => message.type === PopupMessage.Sessions);
  assert.equal(sessions.at(-1).items[0].clientId, clientA);
  await c.revoke(sessions.at(-1).items[0].sessionId);
  assert.deepEqual(messages.filter(message => message.type === PopupMessage.Sessions).at(-1).items, []);
});

test('denied, expired, and auto approval changes push fresh popup lists', async () => {
  const api = new FakeChrome();
  let now = 1000;
  const c = manual(new ExtensionController(api, () => now));
  const messages = [];
  c.popups.add({ postMessage: message => messages.push(message) });
  const denied = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  c.deny(denied.pendingId);
  assert.deepEqual(messages.filter(message => message.type === PopupMessage.Pending).at(-1).items, []);
  await c.dispatch(Wire.SessionRequest, { clientId: clientB, mode: 'attachExisting', tabId: 1 });
  now += Limits.PendingMs + 1;
  c.sweep();
  assert.deepEqual(messages.filter(message => message.type === PopupMessage.Pending).at(-1).items, []);
  messages.length = 0;
  await c.popup({ type: PopupMessage.SetAutoApproval, enabled: false },
    { url: api.runtime.getURL('popup.html') }, { postMessage() {} });
  assert.equal(messages.filter(message => message.type === PopupMessage.Pending).length, 1);
  assert.equal(messages.filter(message => message.type === PopupMessage.Sessions).length, 1);
});

test('auto approval of a closed tab denies the request instead of leaving it pending', async () => {
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  api.tabs.data.delete(1);
  const result = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  assert.equal(result.status, Wire.Denied);
  assert.equal(c.pending.size, 0);
});

test('approval of a closed tab reports invalid_request instead of denying', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting', tabId: 1 });
  api.tabs.data.delete(1);
  await assert.rejects(c.approve(pending.pendingId, 1), /invalid_request/);
  assert.notEqual(c.results.get(pending.pendingId)?.status, Wire.Denied);
  const messages = [];
  await c.popup({ type: PopupMessage.Approve, pendingId: pending.pendingId, tabId: 1 },
    { url: api.runtime.getURL('popup.html') }, { postMessage: message => messages.push(message) });
  assert.deepEqual(messages, [{ type: PopupMessage.Error, message: Failure.Invalid }]);
});

test('heartbeats renew a client lease and expiry removes the grant', async () => {
  const api = new FakeChrome();
  let now = 1000;
  const c = new ExtensionController(api, () => now);
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'attachExisting' });
  await c.approve(pending.pendingId, 1);
  const approval = await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId });
  now += 10_000;
  await c.dispatch(Wire.Heartbeat, { clientId: clientA });
  now += 10_000;
  c.sweep();
  assert.equal(c.sessions.size, 1);
  now += 6_000;
  c.sweep();
  assert.equal(c.sessions.size, 0);
  await assert.rejects(c.dispatch(Wire.ListTabs, { clientId: clientA, sessionId: approval.sessionId }), /not_authorized/);
});

test('extension reloads once when the build on disk changes and no session is active', async () => {
  const api = new FakeChrome();
  let reloads = 0;
  api.runtime.getManifest = () => ({ version: '1.1.0' });
  api.runtime.reload = () => { reloads++; };
  const c = new ExtensionController(api);
  c.start();
  try {
    const status = build => ({ type: Broker.Status, mode: Broker.Auto, state: Broker.StateRunning, [Broker.Extension]: { [Broker.Build]: build } });
    api.native.onMessage.fire(status('1.1.0'));
    await new Promise(r => setTimeout(r, 10));
    assert.equal(reloads, 0);
    c.sessions.set('busy', { clientId: clientA });
    api.native.onMessage.fire(status('1.1.0 (next)'));
    await new Promise(r => setTimeout(r, 10));
    assert.equal(reloads, 0);
    c.sessions.delete('busy');
    await c.reloadIfIdle();
    assert.equal(reloads, 1);
    assert.equal(api.storage.data[Storage.Reloaded], '1.1.0 (next)');
    c.reloadTried = null;
    await c.reloadIfIdle();
    assert.equal(reloads, 1);
  } finally { c.stop(); }
});

test('newGroup approval waits for its initial blank navigation to commit', async () => {
  const api = new FakeChrome();
  const c = manual(new ExtensionController(api));
  const get = api.tabs.get;
  let reads = 0;
  api.tabs.get = async id => {
    const tab = await get(id);
    if (tab.groupId === 9 && ++reads === 1) return { ...tab, url: '', pendingUrl: 'about:blank' };
    return tab;
  };
  const pending = await c.dispatch(Wire.SessionRequest, { clientId: clientA, mode: 'newGroup', url: 'https://safe.test/start' });
  await c.approve(pending.pendingId);
  const grant = await c.approvalStatus({ clientId: clientA, pendingId: pending.pendingId });
  assert.equal(grant.status, 'approved');
  assert.ok(grant.sessionId);
  assert.ok(reads >= 2);
});

test('only the top-level options page can request settings and receive its own native reply', async t => {
  const api = new FakeChrome();
  api.runtime.id = 'unit';
  api.runtime.onMessage = new Event();
  const service = new ExtensionController(api);
  service.start();
  t.after(() => service.stop());
  await service.ready;
  const [handle] = api.runtime.onMessage.listeners;
  const page = {id:'unit',url:api.runtime.getURL('options.html#paths'),frameId:0};
  const msg = {type:'settings.request',action:'save',values:{language:'zh-CN'},file:'/other'};
  const replies = [];
  const reply = value => replies.push(value);
  for (const sender of [{...page,id:'other'},{...page,frameId:1},{...page,url:api.runtime.getURL('popup.html')},
    {...page,url:'https://example.test/options.html'}]) {
    assert.equal(handle(msg,sender,reply),false);
  }
  assert.equal(api.native.messages.some(m=>m.type===msg.type),false);
  assert.equal(handle(msg,page,reply),true);
  const forwarded = api.native.messages.at(-1);
  assert.equal(forwarded.file,undefined);
  assert.deepEqual(forwarded.values,msg.values);
  api.native.onMessage.fire({type:'settings.result',id:'wrong',values:{}});
  assert.equal(replies.length,0);
  api.native.onMessage.fire({type:'settings.result',id:forwarded.id,values:msg.values});
  assert.equal(replies.length,1);
  assert.deepEqual(replies[0].values,msg.values);
  handle({...msg,action:'read'},page,reply);
  api.native.onDisconnect.fire();
  assert.equal(replies[1].error,'unavailable');
  assert.equal(replies[1].code, NativeStatus.Host);
  const initial = api.nativeConnections;
  assert.equal(handle({...msg,action:'read'}, {...page,url:api.runtime.getURL('options.html?source=test#tools')}, reply), true);
  assert.equal(api.nativeConnections, initial + 1);
  api.native.onMessage.fire({type:'settings.result',id:api.native.messages.at(-1).id,values:{browser:'edge'}});
  assert.deepEqual(replies[2].values,{browser:'edge'});
});

test('capabilities expose the loaded release and build without the manifest key',async()=>{
  const api = new FakeChrome();
  const c = new ExtensionController(api);
  api.runtime.getManifest=()=>({ version:'1.2.0', version_name:'1.2.0 (20261223T120000)', key:'fixture' });
  const cap=await c.dispatch(Wire.Capabilities,{clientId:clientA});
  assert.equal(cap.version,'1.2.0');
  assert.equal(cap.build,'1.2.0 (20261223T120000)');
  assert.equal(cap.key,undefined);
  api.runtime.getManifest=()=>({version:'1.2.0'});
  assert.equal((await c.dispatch(Wire.Capabilities,{clientId:clientA})).build,null);
});

test('viewport captures are bound to the approved tab and revoked before encoding on navigation', async () => {
  const {api,c,approved}=await approvedExisting();
  const ids={ clientId:clientA, sessionId:approved.sessionId, pageId:approved.pages[0].pageId };
  await c.dispatch(Wire.Attach,ids);
  const args={ ...ids,method:'Page.captureScreenshot',expectedOrigin:'https://example.test',
    viewportImage:{width:200,height:100,sourceWidth:400,sourceHeight:200,left:0},
    params:{fromSurface:false,captureBeyondViewport:true} };
  let calls=0;
  api.debugger.sendCommand=async (target,method,params)=>{
    assert.deepEqual(target,{tabId:1});
    if (method==='Page.stopScreencast') return {};
    assert.equal(method,'Page.startScreencast');
    assert.deepEqual(params,{format:'jpeg',quality:85,everyNthFrame:1,maxFramesInFlight:1,maxWidth:48,maxHeight:48});
    calls++;
    api.tabs.data.set(1,{...api.tabs.data.get(1),url:'https://changed.test/hidden'});
    c.event(target,'Page.screencastFrame',{data:'discarded'});
    return {};
  };
  await assert.rejects(c.dispatch(Wire.Cdp,{...args,expectedOrigin:'https://changed.test'}),/not_authorized/);
  await assert.rejects(c.dispatch(Wire.Cdp,{...args,expectedOrigin:undefined}),/invalid_request/);
  assert.equal(calls,0);
  await assert.rejects(c.dispatch(Wire.Cdp,args),/not_authorized/);
  assert.equal(calls,1);
  assert.deepEqual(api.windows.focused,[]);
});

test('viewport sampling drops old surfaces, stays private and releases on failure', async t => {
  const {api,c,approved}=await approvedExisting();
  const ids={clientId:clientA,sessionId:approved.sessionId,pageId:approved.pages[0].pageId};
  await c.dispatch(Wire.Attach,ids);
  const page=c.pages.get(ids.pageId), target={tabId:1};
  const sent=[];
  c.reply=event=>sent.push(event);
  const url=api.tabs.data.get(1).url;
  const send=api.debugger.sendCommand;
  api.debugger.sendCommand=async (target,method,params)=>{
    if (method==='Page.startScreencast' && !params.maxWidth) {
      c.event({tabId:2},'Page.screencastFrame',{data:'different-tab'});
      c.event(target,'Page.screencastFrame',{data:'different-frame'},'child');
      c.event(target,'Page.screencastFrame',{data:'late-first-surface',sessionId:1});
      c.event(target,'Page.screencastFrame',{data:'current',sessionId:2});
      c.event(target,'Page.screencastFrame',{data:'ignored'});
    }
    return send(target,method,params);
  };
  const frame=c.viewportFrame(page,url);
  await assert.rejects(c.viewportFrame(page,url),/debugger_busy/);
  c.event(target,'Page.screencastFrame',{data:'stale',sessionId:1});
  assert.equal(await frame,'current');
  c.event(target,'Page.screencastFrame',{data:'too-late'});
  assert.deepEqual(sent,[]);
  assert.equal(c.viewportFrames.size,0);
  t.mock.timers.enable({apis:['setTimeout']});
  const expired=c.viewportFrame(page,url);
  t.mock.timers.tick(5300);
  await assert.rejects(expired,/image_timeout/);
  assert.equal(c.viewportFrames.size,0);
  const moved=c.viewportFrame(page,url);
  c.checkUrl(1,'https://example.test/moved');
  await assert.rejects(moved,/not_authorized/);
  const calls=api.debugger.calls.map(a=>a[0]);
  assert.equal(calls.filter(s=>s==='Page.startScreencast').length,4);
  assert.equal(calls.filter(s=>s==='Page.stopScreencast').length,4);
  assert.equal(calls.includes('Page.screencastFrameAck'),false);
  assert.equal(c.viewportFrames.size,0);
});
