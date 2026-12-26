import { SettingsMessage as Msg } from './protocol.js';

/** Only a top-level extension settings page may use the existing native port. */
export class SettingsBridge {
  constructor(runtime, port) {
    this.runtime = runtime;
    this.port = port;
    this.pending = new Map();
  }

  listen() {
    this.runtime.onMessage?.addListener((msg, sender, reply) => {
      if (msg?.type !== Msg.Request || sender.id !== this.runtime.id ||
          sender.url?.split('#', 1)[0] !== this.runtime.getURL(Msg.Page) || (sender.frameId ?? 0) !== 0) return false;
      const port = this.port();
      if (!port) { reply({ error: 'unavailable' }); return false; }
      const id = crypto.randomUUID();
      const timer = setTimeout(() => this.finish(id, { error: 'unavailable' }), Msg.Timeout);
      this.pending.set(id, { timer, reply });
      try {
        port.postMessage({ type: Msg.Request, id, action: msg.action, revision: msg.revision, values: msg.values });
      } catch { this.finish(id, { error: 'unavailable' }); }
      return true;
    });
  }

  receive(msg) {
    if (msg?.type !== Msg.Result) return false;
    this.finish(msg.id, msg);
    return true;
  }

  finish(id, result) {
    const item = this.pending.get(id);
    if (!item) return;
    this.pending.delete(id);
    clearTimeout(item.timer);
    item.reply(result);
  }

  disconnect() {
    for (const id of this.pending.keys()) this.finish(id, { error: 'unavailable' });
  }
}
