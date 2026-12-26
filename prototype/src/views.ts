import type { Params } from './protocol.js';
import { Settings } from './settings.mjs';

const interactions = new Set(['click', 'fill', 'press', 'hover']);
type View = { params: Params; url: string; tree: string };
type Meta = { automatic?: boolean; baseline?: View };

/** Keeps small, page-local snapshots for incremental MCP responses. */
export class Views {
  static readonly MaxChars = Settings.DEFAULTS.snapshotMaxChars;
  constructor(private maxChars = Views.MaxChars) {}
  static readonly Pages = 32;
  private views = new Map<string, View>();
  private meta = new WeakMap<Params, Meta>();
  // A document UUID repeats on every element. Keep it in MCP and never reuse an alias.
  private docs = new Map<string, { key: string; prefix: string }>();
  private aliases = new Map<string, string>();
  private serial = 0;

  private shorten(key: string, ref: string): string {
    const match = /^(t[a-f0-9]{32})(e\d+)$/.exec(ref);
    if (!match) return ref;
    const prefix = match[1];
    let alias = this.aliases.get(key + prefix);
    if (!alias) {
      alias = 'd' + ++this.serial;
      this.docs.set(alias, { key, prefix });
      this.aliases.set(key + prefix, alias);
      if (this.docs.size > 256) this.forget(this.docs.keys().next().value!);
    }
    return alias + match[2];
  }

  private forget(alias: string): void {
    const doc = this.docs.get(alias)!;
    this.aliases.delete(doc.key + doc.prefix);
    this.docs.delete(alias);
  }

  private expand(key: string, ref: string): string {
    const match = /^(d\d+)(e\d+)$/.exec(ref);
    if (!match) return ref;
    const doc = this.docs.get(match[1]);
    if (!doc || doc.key !== key) throw Error('ref_stale');
    return doc.prefix + match[2];
  }

  prepare(method: string, source: Params): Params {
    const p: Params = { ...source };
    const key = Views.key(p);
    if (method === 'trace' && p.op === 'resume') this.views.clear();
    if (key) {
      if (p.ref) p.ref = this.expand(key, p.ref);
      if (p.scopeRef) p.scopeRef = this.expand(key, p.scopeRef);
      if (p.observe?.scopeRef) p.observe = { ...p.observe, scopeRef: this.expand(key, p.observe.scopeRef) };
    }
    if (method === 'release') this.dropSession(p.sessionId);
    if (method === 'closeTab' || method === 'navigate') this.dropPage(p);
    if (method === 'snapshot') {
      if (p.view === 'layout' || p.view === 'vision') return p;
      p.compact = p.compact !== false;
      if (p.compact) p.maxChars ??= this.maxChars;
      else this.dropPage(p);
      const baseline = key ? this.views.get(key) : undefined;
      const deltaAllowed = p.compact !== false && p.diff !== false;
      if (deltaAllowed && baseline && Views.same(baseline.params, p) && baseline.url) {
        this.meta.set(p, { baseline });
      }
      delete p.diff;
    } else if (interactions.has(method) && p.observe === undefined) {
      const prior = key ? this.views.get(key) : undefined;
      if (prior && prior.params.compact === true && prior.params.outline !== true && prior.params.depth === undefined) {
        const observe: Params = { compact: true, maxChars: prior.params.maxChars ?? this.maxChars };
        for (const k of ['scope', 'scopeRef', 'refs', 'match'] as const)
          if (prior.params[k] !== undefined) observe[k] = prior.params[k];
        p.observe = observe;
        this.meta.set(p, { automatic: true, baseline: prior });
      }
    }
    return p;
  }

  finish(method: string, p: Params, result: Params): Params {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
    const out: Params = { ...result };
    const key = Views.key(p);
    const meta = this.meta.get(p) ?? {};
    if (key && (['snapshot', 'locate'].includes(method) || interactions.has(method))) {
      const short = (s: string) => s.replace(/\[ref=(t[a-f0-9]{32}e\d+)\]/g,
        (_, ref) => '[ref=' + this.shorten(key, ref) + ']');
      if (p.compact && typeof out.tree === 'string') out.tree = short(out.tree);
      if (typeof out.after?.tree === 'string') out.after = { ...out.after, tree: short(out.after.tree) };
      const target = (value: Params): Params => {
        const item = { ...value };
        if (item.ref) item.ref = this.shorten(key, item.ref);
        if (item.context) item.context = target(item.context);
        if (item.actionable) item.actionable = target(item.actionable);
        return item;
      };
      if (out.target) out.target = target(out.target);
      if (out.candidates) out.candidates = out.candidates.map(target);
      if (method === 'snapshot' && out.controls) out.controls = out.controls.map(target);
    }
    if (method === 'snapshot' && typeof result.tree === 'string' && typeof result.url === 'string' && !result.error) {
      const current: View = { params: Views.viewParams(p), url: result.url, tree: out.tree };
      if (p.compact === true && p.diff !== false && meta.baseline && meta.baseline.url === current.url) {
        const diff = Views.diff(meta.baseline.tree, current.tree);
        if (!diff.changed) {
          out.tree = '';
          out.unchanged = true;
        } else if (diff.tree.length < current.tree.length || !diff.tree) {
          out.tree = diff.tree;
          out.line = diff.line;
          out.removed = diff.removed;
          out.delta = true;
        }
      }
      out.refs = Views.refCount(out.tree);
      if (p.compact) { delete out.engine; delete out.hint; }
      if (key && p.compact === true) this.save(key, current);
      if (!result.tree && typeof p.match === 'string' && p.match.includes('|'))
        out.hint = 'match is literal. For alternatives, pass an array of strings.';
    }
    if (interactions.has(method) && meta.automatic && out.observed === true && out.after && typeof out.after.tree === 'string') {
      const after = { ...out.after };
      const fullTree = after.tree;
      const prior = meta.baseline;
      const url = typeof after.url === 'string' ? after.url : '';
      if (prior && url && url === prior.url) {
        const d = Views.diff(prior.tree, after.tree);
        if (!d.changed) { after.tree = ''; after.unchanged = true; }
        else if (d.tree.length < after.tree.length || !d.tree) {
          after.tree = d.tree; after.line = d.line; after.removed = d.removed; after.delta = true;
        }
      }
      after.refs = Views.refCount(after.tree);
      out.after = after;
      if (key && url && prior) this.save(key, { params: prior.params, url, tree: fullTree });
    }
    return out;
  }

  clear(): void { this.views.clear(); this.docs.clear(); this.aliases.clear(); this.meta = new WeakMap(); }

  private save(key: string, view: View): void {
    this.views.delete(key); this.views.set(key, view);
    while (this.views.size > Views.Pages) this.views.delete(this.views.keys().next().value!);
  }
  private dropPage(p: Params): void { const key = Views.key(p); if (key) this.views.delete(key); }
  private dropSession(sessionId: unknown): void {
    if (typeof sessionId !== 'string') return;
    for (const [alias, doc] of this.docs) if (doc.key.startsWith(`${sessionId}\u0000`)) this.forget(alias);
    for (const key of this.views.keys()) if (key.startsWith(`${sessionId}\u0000`)) this.views.delete(key);
  }
  private static key(p: Params): string | undefined {
    return typeof p.sessionId === 'string' && typeof p.pageId === 'string' ? `${p.sessionId}\u0000${p.pageId}` : undefined;
  }
  private static viewParams(p: Params): Params {
    const out: Params = {};
    for (const k of ['scope', 'scopeRef', 'match', 'outline', 'depth', 'refs', 'maxChars'] as const) out[k] = p[k];
    out.compact = p.compact !== false;
    out.maxChars ??= Views.MaxChars;
    return out;
  }
  private static same(a: Params, b: Params): boolean {
    const x = Views.viewParams(a), y = Views.viewParams(b);
    return ['scope', 'scopeRef', 'match', 'outline', 'depth', 'refs', 'maxChars'].every(k =>
      x[k] === y[k] || (k === 'match' && Array.isArray(x[k]) && Array.isArray(y[k]) &&
        x[k].length === y[k].length && x[k].every((term: string, i: number) => term === y[k][i])));
  }
  private static refCount(tree: string): number { return [...tree.matchAll(/\[ref=[a-z0-9]+\]/g)].length; }
  private static diff(oldTree: string, newTree: string) {
    if (oldTree === newTree) return { changed: false, tree: '', removed: 0, line: 1 };
    const a = oldTree ? oldTree.split('\n') : [], b = newTree ? newTree.split('\n') : [];
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
    return { changed: true, line: prefix + 1, tree: b.slice(prefix, b.length - suffix).join('\n'), removed: a.length - prefix - suffix };
  }
}
