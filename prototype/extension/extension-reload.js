import { Failure, Limits } from './protocol.js';

export class ExtensionReload {
  static Probe = 'tether.reload.probe.v1';
  static Request = 'tether.reload.request.v1';
  static Timeout = 10000;
  static Interval = 150;
  pending = new Map();

  constructor(runtime) { this.runtime = runtime; }

  async run(id) {
    if (typeof id !== 'string' || !Limits.ExtensionId.test(id)) throw Error(Failure.Invalid);
    if (id === this.runtime.id) throw Error(Failure.ExtensionSelf);
    if (!this.pending.has(id)) {
      const job = this.reload(id).finally(() => this.pending.delete(id));
      this.pending.set(id, job);
    }
    return this.pending.get(id);
  }

  async reload(id) {
    const end = Date.now() + ExtensionReload.Timeout;
    const probe = { type: ExtensionReload.Probe };
    const before = await this.send(id, probe, end);
    if (!this.ready(before)) throw Error(Failure.ExtensionUnavailable);
    // Only send the mutation once, to the worker that answered the probe.
    const request = { type: ExtensionReload.Request, instance: before.instance };
    const ack = await this.send(id, request, end);
    if (ack?.accepted !== before.instance) throw Error(Failure.ExtensionUnconfirmed);
    while (Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, ExtensionReload.Interval));
      const current = await this.send(id, probe, end);
      if (this.ready(current) && current.instance !== before.instance)
        return { extensionId: id, reloaded: true, version: current.version };
    }
    throw Error(Failure.ExtensionUnconfirmed);
  }

  ready(reply) {
    return reply?.type === ExtensionReload.Probe && typeof reply.instance === 'string' &&
      reply.instance.length === 36 && typeof reply.version === 'string' && /^\d+(?:\.\d+){0,3}$/.test(reply.version);
  }

  async send(id, message, end) {
    const remaining = end - Date.now();
    if (remaining <= 0) return;
    let timer;
    try {
      return await Promise.race([
        this.runtime.sendMessage(id, message),
        new Promise(resolve => { timer = setTimeout(resolve, remaining); }),
      ]);
    } catch {
      // Chrome rejects messages while the old worker is gone and the new one is starting.
      return undefined;
    } finally { clearTimeout(timer); }
  }
}
