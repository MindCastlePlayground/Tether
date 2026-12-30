import { Locale } from './i18n.js';
import { NativeStatus, SettingsMessage as Msg } from './protocol.js';

class Options {
  static Defaults = {
    mcpProfile: 'full', snapshotMaxChars: 1600, language: '', browser: 'chrome',
    brokerAutostart: true, browserWake: true, runtime: '', clientConfig: '', scriptsDir: '',
  };
  static Errors = {
    unavailable: 'settingsUnavailable', read: 'settingsReadError', write: 'settingsWriteError',
    invalid: 'settingsInvalid', conflict: 'settingsConflict',
  };

  locale = new Locale(chrome);
  form = document.querySelector('form');
  fields = document.querySelector('#fields');
  budget = document.querySelector('#budget');
  save = document.querySelector('#save');
  discard = document.querySelector('#discard');
  reload = document.querySelector('#reload');
  status = document.querySelector('#status');
  message = document.querySelector('#error');
  loading = document.querySelector('#loading');
  file = document.querySelector('#file');
  busy = false;
  dirty = false;
  conflict = false;
  current = null;

  localize() {
    document.documentElement.lang = this.locale.language;
    document.title = this.text('globalSettings') + ' · Tether';
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = this.text(el.dataset.i18n);
    for (const el of document.querySelectorAll('[data-label]')) el.setAttribute('aria-label', this.text(el.dataset.label));
    for (const el of document.querySelectorAll('[data-placeholder]')) el.placeholder = this.text(el.dataset.placeholder);
  }

  async start() {
    await this.locale.load();
    this.localize();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !Object.hasOwn(changes, Locale.Key)) return;
      const choice = changes[Locale.Key].newValue;
      this.locale.choice = Locale.valid(choice) ? choice : Locale.Auto;
      this.localize();
    });
    for (const tiles of document.querySelectorAll('.tiles')) {
      for (let i = 0; i < 35; i++) tiles.append(document.createElement('i'));
    }
    this.reload.addEventListener('click', () => this.request(Msg.Read));
    document.querySelector('#copy').addEventListener('click', () => this.copy());
    this.form.addEventListener('input', () => this.edit());
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      if (!this.save.disabled) this.request(Msg.Save);
    });
    this.form.addEventListener('reset', event => {
      event.preventDefault();
      if (this.conflict) this.request(Msg.Read);
      else this.fill(this.current);
    });
    window.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!this.form.hidden && !this.save.disabled) this.form.requestSubmit();
      }
    });
    window.addEventListener('beforeunload', event => {
      if (this.dirty) { event.preventDefault(); event.returnValue = true; }
    });
    window.addEventListener('scroll', () => this.highlight(), { passive: true });
    window.addEventListener('resize', () => this.highlight());
    window.addEventListener('hashchange', () => this.highlight());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !this.dirty && !this.conflict) this.request(Msg.Read);
    });
    await this.request(Msg.Read);
  }

  text(key) { return this.locale.get(key); }

  highlight() {
    if (this.form.hidden) return;
    const links = [...document.querySelectorAll('nav a')];
    const reachedEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    const target = links.find(link => link.hash === location.hash);
    const top = target && document.querySelector(target.hash).getBoundingClientRect().top;
    const active = reachedEnd && top >= 0 && top < window.innerHeight ? target
      : reachedEnd && window.scrollY > 0 ? links.at(-1)
      : links.findLast(link => document.querySelector(link.hash).getBoundingClientRect().top < window.innerHeight * .35);
    for (const link of links) {
      if (link === (active ?? links[0])) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }

  async copy() {
    const result = document.querySelector('#copy-result');
    try {
      await navigator.clipboard.writeText(this.file.textContent);
      this.label(result, 'settingsCopied');
    } catch { this.label(result, 'settingsCopyFailed'); }
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => { result.textContent = ''; delete result.dataset.i18n; }, 2500);
  }

  label(element, key) {
    element.dataset.i18n = key;
    element.textContent = this.text(key);
  }

  note(key, state = '') {
    this.label(this.status, key);
    this.status.parentElement.dataset.state = state;
  }

  fill(result) {
    const opening = this.form.hidden;
    this.current = result;
    this.conflict = false;
    document.querySelector('nav').hidden = false;
    this.form.hidden = false;
    for (const [key, fallback] of Object.entries(Options.Defaults)) {
      const control = this.form.elements.namedItem(key);
      const value = result.values[key] ?? fallback;
      if (typeof fallback === 'boolean') control.checked = value;
      else control.value = value;
    }
    this.label(this.save, result.exists ? 'settingsSave' : 'settingsCreate');
    this.label(this.discard, 'settingsReset');
    this.edit();
    if (opening) document.querySelector('section:target')?.scrollIntoView();
    this.highlight();
  }

  collect() {
    const values = {};
    for (const [key, fallback] of Object.entries(Options.Defaults)) {
      const control = this.form.elements.namedItem(key);
      const value = typeof fallback === 'boolean' ? control.checked
        : typeof fallback === 'number' ? control.valueAsNumber : control.value;
      if (value === '') continue;
      // Unset fields keep inheriting the runtime defaults across upgrades.
      const initial = !this.current.exists && ['mcpProfile', 'snapshotMaxChars'].includes(key);
      if (initial || Object.hasOwn(this.current.values, key) || value !== fallback) values[key] = value;
    }
    return values;
  }

  edit() {
    const values = this.collect();
    const initial = this.current.values;
    this.dirty = Object.entries(Options.Defaults).some(([key, fallback]) =>
      (values[key] ?? fallback) !== (initial[key] ?? fallback));
    const valid = this.budget.validity.valid;
    this.budget.setAttribute('aria-invalid', String(!valid));
    document.querySelector('#budget-error').hidden = valid;
    const badPath = [...this.form.querySelectorAll('input[type=text]')].some(el => el.value && !el.value.trim());
    this.save.disabled = this.busy || this.conflict || !valid || badPath || (!this.dirty && this.current.exists);
    this.discard.disabled = this.busy || (!this.dirty && !this.conflict);
    this.reload.disabled = this.busy || this.dirty;
    if (this.conflict) this.note('settingsConflict', 'error');
    else if (badPath) this.note('settingsPathError', 'error');
    else if (this.dirty) this.note('settingsUnsaved', 'dirty');
    else this.note(this.current.exists ? 'settingsReady' : 'settingsMissing');
  }

  async request(action) {
    if (this.busy) return;
    const writing = action === Msg.Save;
    const message = { type: Msg.Request, action };
    if (writing) {
      message.revision = this.current.revision;
      message.values = this.collect();
    }
    this.busy = this.reload.disabled = this.save.disabled = this.discard.disabled = this.fields.disabled = true;
    this.message.hidden = true;
    this.loading.hidden = !this.form.hidden;
    if (!this.form.hidden) this.note(writing ? 'settingsSaving' : 'settingsReading');
    let result;
    try { result = await chrome.runtime.sendMessage(message); }
    catch { result = { error: 'unavailable' }; }
    this.busy = this.fields.disabled = false;
    this.loading.hidden = true;
    if (result?.file) {
      this.file.textContent = result.file;
      document.querySelector('#source').hidden = false;
    }
    if (!result?.values || result.error) {
      const error = result?.error ?? 'unavailable';
      const key = NativeStatus.SetupCodes.has(result?.code)
        ? NativeStatus.Hints[result.code] : Options.Errors[error] ?? 'settingsUnavailable';
      if (this.current) {
        this.conflict ||= error === 'conflict';
        this.edit();
        this.note(key, 'error');
        if (this.conflict) this.label(this.discard, 'settingsReloadDiscard');
      } else {
        this.label(this.message, key);
        this.message.hidden = false;
        this.reload.disabled = false;
        this.label(this.reload.querySelector('span'), 'settingsRetry');
      }
      return;
    }
    this.label(this.reload.querySelector('span'), 'settingsRefresh');
    this.fill(result);
    if (writing) this.note('settingsSaved', 'saved');
  }
}

new Options().start();
