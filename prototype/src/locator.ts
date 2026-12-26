import type { Page, Locator } from 'playwright-core';
import { Refs } from './refs.js';
import { BusinessSelector } from './business.js';
import { Find, FindCode, FindHint, Method, Strategy, type Params } from './protocol.js';

interface Info { role: string; name: string }
interface Try { sel: string; how: string; hint?: string }
/** A resolved element, or a refusal that guarantees nothing was executed. */
export type Resolved = { loc: Locator; how: string; hint?: string } | { fail: Params };

/** Supports a small set of local rewrites without dropping selector constraints. */
export class Rewrite {
  static texts(sel: string): string[] {
    const out = [...sel.matchAll(Find.Quoted)].map(m => m[2].trim()).filter(Boolean);
    if (!out.length && !Find.Bare.test(sel) && sel.trim()) out.push(sel.trim());
    return [...new Set(out)];
  }
  static role(sel: string): string | undefined {
    return Find.Roles[sel.match(Find.Tag)?.[1]?.toLowerCase() ?? ''];
  }
  static q(text: string, exact: boolean): string { return JSON.stringify(text) + (exact ? 's' : 'i'); }
  static contains(sel: string): string | undefined {
    let out = '', quote = '', brackets = 0, changed = false;
    for (let i = 0; i < sel.length; i++) {
      const c = sel[i];
      if (c === '\\') { out += sel.slice(i, i + 2); i++; continue; }
      if (quote) { out += c; if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") { quote = c; out += c; continue; }
      if (c === '[') brackets++;
      if (c === ']') brackets--;
      if (!brackets && sel.startsWith(':contains(', i)) { out += ':has-text('; i += 9; changed = true; }
      else out += c;
    }
    return changed && !quote && brackets === 0 ? out : undefined;
  }
  static all(sel: string, method: string): Try[] {
    const list: Try[] = [{ sel, how: Strategy.Selector }];
    // Only a simple predicate can be rewritten without changing unrelated text() expressions.
    if (/^(?:xpath=)?\/\/[\w-]+(?:\[@[\w-]+=["'][^"']*["']\])*\[(?:text\(\)\s*=\s*["'][^"']*["']|contains\(text\(\),\s*["'][^"']*["']\))\]$/.test(sel)) list.push({ sel: sel.replace('text()', 'normalize-space(.)'), how: Strategy.XPathText, hint: FindHint.XPathText });
    const contains = Rewrite.contains(sel);
    if (contains) list.push({ sel: contains, how: Strategy.Contains, hint: FindHint.Fallback });
    return list;
  }
}

/** Compacts Playwright's AI aria snapshot and remembers role/name per ref. */
export class Snapshot {
  static brief(raw: string, match?: string | string[], compact = true): { tree: string; omitted: boolean } {
    // A single tracking URL can exceed the entire view. Keep the link and its
    // ref, and never present a partial URL as a usable navigation target.
    const all = raw.split('\n');
    const lines = compact ? all.filter(line => line.length <= 256 || !/^\s*- \/url: /.test(line)) : all;
    let omitted = lines.length !== all.length;
    if (match) {
      const keys = (Array.isArray(match) ? match : [match]).map(s => s.toLowerCase());
      const keep = new Set<number>();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].toLowerCase();
        if (!keys.some(key => line.includes(key))) continue;
        keep.add(i - 1).add(i).add(i + 1);
      }
      return { tree: lines.filter((_, i) => keep.has(i)).join('\n'), omitted };
    }
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const group = lines[i].match(/^( *)- (list|table|rowgroup)(?: |:|$)/);
      out.push(lines[i]);
      if (!group) continue;
      const indent = group[1].length;
      const item = group[2] === 'list' ? '- listitem' : '- row';
      let end = i + 1, count = 0, cut = 0;
      for (; end < lines.length; end++) {
        const line = lines[end];
        const text = line.trimStart();
        const depth = line.length - text.length;
        if (depth <= indent) break;
        if (depth === indent + 2 && (text === item || text.startsWith(item + ':') || text.startsWith(item + ' '))) {
          if (++count === 3) cut = end;
        }
      }
      if (count <= 3) continue;
      out.push(...lines.slice(i + 1, cut), ' '.repeat(indent + 2) + '… (+' + (count - 2) + ')');
      omitted = true;
      i = end - 1;
    }
    return { tree: out.join('\n'), omitted };
  }
  static parse(raw: string): Map<string, Info> {
    const refs = new Map<string, Info>();
    for (const line of raw.split('\n')) {
      const m = line.match(Find.Line);
      if (!m) continue;
      let name = '';
      try { name = m[2] ? JSON.parse(`"${m[2]}"`) : ''; } catch { name = m[2] ?? ''; }
      refs.set(m[3], { role: m[1], name });
    }
    return refs;
  }
  /** Drops unnamed generic wrappers (div/span soup) and lifts their children. */
  static compact(raw: string): string {
    const out: string[] = [];
    const dropped: number[] = [];
    for (const line of raw.split('\n')) {
      const indent = line.length - line.trimStart().length;
      while (dropped.length && indent <= dropped[dropped.length - 1]) dropped.pop();
      if (Find.Leaf.test(line)) continue;
      if (Find.Container.test(line)) { dropped.push(indent); continue; }
      out.push(' '.repeat(Math.max(0, indent - dropped.length * 2)) + line.trimStart());
    }
    return out.join('\n');
  }
  static cut(tree: string, max: number): { tree: string; truncated: boolean } {
    if (tree.length <= max) return { tree, truncated: false };
    const end = tree.lastIndexOf('\n', max);
    return { tree: end > 0 ? tree.slice(0, end) : '', truncated: true };
  }
}

/** Snapshot, precise locator lookup and tolerant resolution for one Playwright page. */
export class Finder {
  private static wait(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)); }
  private static async count(loc: Locator): Promise<number> { try { return await loc.count(); } catch { return -1; } }

  private static async scope(page: Page, p: Params): Promise<Resolved | undefined> {
    if (p.scope !== undefined && p.scopeRef !== undefined) return { fail: { sideEffect: 'none', error: FindCode.ScopeConflict, hint: FindHint.Scope } };
    if (p.scopeRef) return Finder.byRef(page, p.scopeRef);
    if (!p.scope) return undefined;
    const loc = page.locator(p.scope);
    const n = await Finder.count(loc);
    if (n !== 1) return { fail: { sideEffect: 'none', error: n > 1 ? FindCode.ScopeMany : n < 0 ? FindCode.Invalid : FindCode.Scope, hint: FindHint.Scope } };
    return { loc, how: Strategy.Selector };
  }

  static async snapshot(page: Page, p: Params & { [Find.Probe]?: string | null }): Promise<Params> {
    // Internal waits test the entire semantic snapshot before output limits or ref generation.
    const probe = p[Find.Probe];
    if (probe === null) return { url: page.url() };
    if (probe !== undefined) return { matched: (await page.ariaSnapshot()).includes(probe), url: page.url() };
    const scope = await Finder.scope(page, p);
    if (scope && 'fail' in scope) return scope.fail;
    const depth = Number.isInteger(p.depth) && p.depth > 0 ? p.depth : undefined;
    if (p.refs === false && !p.outline) {
      // Portable steps use semantic locators. Skip document refs and their CDP lookup.
      const raw = await (scope ? scope.loc : page).ariaSnapshot({ depth });
      const max = Math.min(p.maxChars ?? 1600, Find.Chars);
      const brief = p.compact || p.match ? Snapshot.brief(raw, p.match, p.compact !== false) : {tree: raw, omitted: false};
      const cut = Snapshot.cut(brief.tree, max);
      return { url: page.url(), tree: cut.tree || brief.tree.slice(0, max),
        truncated: cut.truncated || brief.omitted, sideEffect: 'none' };
    }
    const raw = await (scope ? scope.loc : page).ariaSnapshot({ mode: Find.AI, depth });
    let tree = Snapshot.compact(raw);
    if (p.outline) {
      const lines = tree.split('\n');
      const selected = lines.filter(line => { const m = line.match(Find.Line); return m && Find.Outline.has(m[1]); });
      // Pages without landmarks still have usable top-level controls.
      tree = (selected.length ? selected : lines.filter(line => line.startsWith('- '))).join('\n');
    }
    const max = Number.isInteger(p.maxChars) && p.maxChars > 0 ? Math.min(p.maxChars, Find.Chars) : Find.Chars;
    const brief = (p.compact || p.match) && !p.outline ? Snapshot.brief(tree, p.match, p.compact !== false) : { tree, omitted: false };
    const first = Snapshot.cut(brief.tree, max);
    const refs = Snapshot.parse(first.tree);
    const mapped = await Refs.batch(page, [...refs.keys()], scope?.loc);
    tree = first.tree.replace(/\[ref=([a-z0-9]+)\]/g, (_, ref) => mapped.get(ref) ? `[ref=${mapped.get(ref)}]` : '');
    const result = Snapshot.cut(tree, max);
    const truncated = brief.omitted || first.truncated || result.truncated;
    return { url: page.url(), title: await page.title(), tree: result.tree, refs: Snapshot.parse(result.tree).size,
      truncated, hint: truncated ? FindHint.Truncated : FindHint.Snapshot, sideEffect: 'none' };
  }

  static async locate(page: Page, p: Params & { [Find.Probe]?: string }): Promise<Params> {
    const scope = await Finder.scope(page, p);
    if (scope && 'fail' in scope) return scope.fail;
    const root = scope ? scope.loc : page;
    let loc: Locator | undefined;
    if (p.ref) {
      const r = await Finder.byRef(page, p.ref);
      if ('fail' in r) return r.fail;
      loc = r.loc;
      if (scope) {
        const within = await scope.loc.evaluate((el, target) => el.contains(target), await loc.elementHandle());
        if (!within) return { count: 0, shown: 0, truncated: false, candidates: [], sideEffect: 'none', hint: FindHint.Missing };
      }
    } else if (p.terms || (p.name && !p.role && !p.text && !p.selector)) {
      const found = await Refs.labels(scope?.loc ?? page.locator(':root'), p.terms ?? [p.name], !!p.exact);
      if (!found) return { sideEffect: 'none', error: FindCode.Stale, hint: FindHint.Stale };
      const candidates = await Finder.list(found.root, found.refs.length, p.details, p.quick, found.refs);
      const result = Finder.found(found.count, candidates);
      if (!found.count && p.name && p.exact) result.hint = FindHint.Caption;
      return result;
    } else if (p.selector) loc = root.locator(p.selector);
    else if (p.role) loc = root.locator(`internal:role=${p.role}` + (p.name ?? p.text ? `[name=${Rewrite.q(p.name ?? p.text, !!p.exact)}]` : ''));
    else if (p.text) loc = root.locator(`internal:text=${Rewrite.q(p.text, !!p.exact)}`);
    if (!loc) return { sideEffect: 'none', error: FindCode.Query };
    if (p[Find.Probe] !== undefined) {
      // Visibility conditions apply to all matches, including those beyond the candidate limit.
      const visible = await loc.filter({visible:true}).count();
      return { matched: p[Find.Probe] === 'visible' ? visible > 0 : visible === 0, url: page.url() };
    }
    const total = await Finder.count(loc);
    if (total < 0) return { sideEffect: 'none', error: FindCode.Invalid, hint: FindHint.Invalid };
    const pinned = total > 1 ? await Refs.candidates(loc, !p.exact ? p.text ?? p.name : undefined) : undefined;
    const candidates = await Finder.list(loc, pinned?.length ?? total, p.details, p.quick, pinned);
    return Finder.found(total, candidates);
  }

  private static found(total: number, candidates: Params[]): Params {
    return { count: total, shown: candidates.length, truncated: total > candidates.length, candidates, sideEffect: 'none',
      ...(total > candidates.length ? { hint: FindHint.Many } : total ? {} : { hint: FindHint.Missing }) };
  }

  /** Resolves a ref or selector to exactly one element before any side effect happens. */
  static async resolve(page: Page, p: Params, method: string): Promise<Resolved> {
    let r = p.ref ? await Finder.byRef(page, p.ref) : await Finder.bySelector(page, p.selector, method);
    if (!('fail' in r) && (method === Method.Click || method === Method.Fill)) r = method === Method.Fill ? await Finder.field(r) : await Finder.actionable(r);
    return r;
  }

  static async target(page: Page, loc: Locator, mark?: (stage:string)=>void): Promise<Params> { return Finder.describe(loc,false,undefined,false,mark); }

  private static async byRef(page: Page, ref: string): Promise<Resolved> {
    const loc = await Refs.loc(page, ref);
    if (await Finder.count(loc) === 1) return { loc, how: Strategy.Ref };
    return { fail: { sideEffect: 'none', error: FindCode.Stale, hint: FindHint.Stale } };
  }

  /** Pin identity before checking visibility or acting; never retain a moving nth() locator. */
  private static async pin(loc: Locator): Promise<Locator | undefined> {
    const ref = await Refs.issue(loc);
    return ref ? Refs.loc(loc.page(), ref) : undefined;
  }

  /** Frame controls share the upload selector syntax and document-owned identities. */
  private static frameSelector(sel: string): { frame: string; inner: string } | undefined {
    if (!sel.startsWith(BusinessSelector.Frame)) return;
    const body = sel.slice(BusinessSelector.Frame.length);
    const cut = body.indexOf(BusinessSelector.Delimiter);
    if (cut <= 0) return;
    const frame = body.slice(0, cut);
    const inner = body.slice(cut + BusinessSelector.Delimiter.length);
    if (!frame || !inner || inner.includes(BusinessSelector.Delimiter)) return;
    return { frame, inner };
  }

  private static async byFrame(page: Page, sel: string): Promise<Resolved | undefined> {
    const parsed = Finder.frameSelector(sel);
    if (!parsed) return;
    let loc: Locator;
    try { loc = page.frameLocator(parsed.frame).locator(parsed.inner); }
    catch { return { fail: { sideEffect: 'none', error: FindCode.Invalid, hint: FindHint.Invalid } }; }
    const end = Date.now() + Find.Wait;
    for (;;) {
      const n = await Finder.count(loc);
      if (n === 1) {
        const pinned = await Finder.pin(loc);
        return pinned ? { loc: pinned, how: Strategy.Selector } : { fail: { sideEffect: 'none', error: FindCode.Stale, hint: FindHint.Stale } };
      }
      if (n > 1) return { fail: { sideEffect: 'none', error: FindCode.Ambiguous, hint: FindHint.Ambiguous, count: n, shown: n } };
      if (n < 0) return { fail: { sideEffect: 'none', error: FindCode.Invalid, hint: FindHint.Invalid } };
      if (Date.now() >= end) return { fail: { sideEffect: 'none', error: FindCode.Missing, hint: FindHint.Missing } };
      await Finder.wait(Find.Step);
    }
  }

  private static async bySelector(page: Page, sel: string, method: string): Promise<Resolved> {
    const framed = await Finder.byFrame(page, sel);
    if (framed) return framed;
    const tries = Rewrite.all(sel, method);
    const end = Date.now() + Find.Wait;
    let invalid = true;
    for (;;) {
      for (const t of tries) {
        const loc = page.locator(t.sel);
        const n = await Finder.count(loc);
        if (n >= 0) invalid = false;
        if (n === 1) { const pinned = await Finder.pin(loc); if (pinned) return { loc: pinned, how: t.how, hint: t.hint }; }
        if (n < 2) continue;
        const shown = await Finder.visible(loc, n);
        if (shown === undefined) return { fail: { sideEffect: 'none', error: FindCode.Unchecked, hint: FindHint.Ambiguous } };
        if (shown.length === 1) return { loc: shown[0], how: t.how + Strategy.Visible, hint: t.hint };
        if (shown.length > 1) return { fail: { sideEffect: 'none', error: FindCode.Ambiguous, hint: FindHint.Ambiguous, strategy: t.how, count: n, shown: Math.min(n, Find.Candidates), truncated: n > Find.Candidates, candidates: await Finder.list(loc, n) } };
      }
      if (invalid || Date.now() >= end) break;
      await Finder.wait(Find.Step);
    }
    if (invalid) return { fail: { sideEffect: 'none', error: FindCode.Invalid, hint: FindHint.Invalid } };
    const suggestions: Params[] = [];
    for (const t of Rewrite.texts(sel)) {
      const loc = page.locator(`internal:text=${Rewrite.q(t.slice(0, Find.Name), false)}`);
      suggestions.push(...await Finder.list(loc, await Finder.count(loc)));
      if (suggestions.length >= Find.Candidates) break;
    }
    return { fail: { sideEffect: 'none', error: FindCode.Missing, hint: FindHint.Missing, tried: tries.map(t => t.how), candidates: suggestions.slice(0, Find.Candidates) } };
  }

  private static async visible(loc: Locator, n: number): Promise<Locator[] | undefined> {
    const out: Locator[] = [];
    // Resolve the complete set at once, then inspect the same element identities.
    const handles = await loc.elementHandles().catch(() => undefined);
    if (!handles) return undefined;
    try {
      if (handles.length !== n) return undefined;
      for (const handle of handles) {
        if (!await handle.evaluate(el => el.isConnected)) return undefined;
        if (!await handle.isVisible()) continue;
        // Pin via identity, then verify that the candidate has not moved since lookup.
        const index = handles.indexOf(handle);
        const pinned = await Finder.pin(loc.nth(index));
        if (!pinned || !await pinned.evaluate((el, original) => el === original, handle)) return undefined;
        out.push(pinned);
      }
      if (await loc.count() !== n) return undefined;
      return out;
    } catch { return undefined; }
    finally { await Promise.all(handles.map(h => h.dispose())); }
  }

  /** Moves a match on nested text (span inside a button) to the control that receives the click. */
  private static async actionable(r: { loc: Locator; how: string; hint?: string }): Promise<Resolved> {
    const up = r.loc.locator(Find.Actionable);
    const ref = await Refs.issue(up);
    if (!ref) return r;
    const loc = await Refs.loc(up.page(), ref);
    const original = await Refs.issue(r.loc);
    if (!original) return { fail: { sideEffect: 'none', error: FindCode.Stale, hint: FindHint.Stale } };
    if (ref === original) return r;
    return { loc, how: r.how + Strategy.Retarget, hint: r.hint ?? FindHint.Retarget };
  }

  private static async field(r: { loc: Locator; how: string; hint?: string }): Promise<Resolved> {
    const ok = await r.loc.evaluate(e => ['INPUT', 'TEXTAREA', 'SELECT', 'LABEL'].includes(e.tagName) || (e as HTMLElement).isContentEditable).catch(() => false);
    if (ok) return r;
    const inner = r.loc.locator(Find.Fillable);
    if (await Finder.count(inner) === 1) {
      const loc = await Finder.pin(inner);
      if (loc) return { loc, how: r.how + Strategy.Inner, hint: r.hint };
    }
    return { fail: { sideEffect: 'none', error: FindCode.Fill, hint: FindHint.Fill, target: await Finder.describe(r.loc) } };
  }

  private static async list(loc: Locator, n: number, details = false, quick = false, pinned?: string[]): Promise<Params[]> {
    const out: Params[] = [];
    const describe = async (i: number) => {
      const ref = pinned ? pinned[i] : await Refs.issue(n === 1 ? loc : loc.nth(i));
      if (!ref) return;
      const item = await Refs.loc(loc.page(), ref);
      const d = await Finder.describe(item, details, ref, quick);
      if (quick) return d;
      const act = await Finder.actionable({ loc: item, how: '' });
      if ('loc' in act && act.loc !== item) d.actionable = await Finder.describe(act.loc);
      return d;
    };
    const count = Math.min(n, Find.Candidates);
    for (let i = 0; i < count; i += 2) {
      const pair = await Promise.all([describe(i), i + 1 < count ? describe(i + 1) : undefined]);
      for (const item of pair) if (item) out.push(item);
    }
    return out;
  }

  /** Role, name and a selector verified to match only this element. */
  static async describe(loc: Locator, details = false, pinned?: string, quick = false, mark?: (stage:string)=>void): Promise<Params> {
    const out: Params = { context: null };
    out.ref = pinned ?? await Refs.issue(loc);
    if (out.ref && !pinned) loc = await Refs.loc(loc.page(), out.ref);
    try {
      const line = (await loc.ariaSnapshot({ depth: 1 })).split('\n')[0];
      const m = line.match(Find.Head);
      if (m) { out.role = m[1]; if (m[2]) out.name = JSON.parse(`"${m[2]}"`).slice(0, Find.Name); }
    } catch {}
    try {
      const e = await Refs.read(loc, ({ elements: [el], injected, frameVisible }, opts) => {
        const { x, y, width, height, right, bottom } = el.getBoundingClientRect();
        const inViewport = width > 0 && height > 0 && right > 0 && bottom > 0 && x < innerWidth && y < innerHeight;
        const coveredBy = inViewport ? injected._engines.get(opts.engine)?.cover(el, {
          left: Math.max(0,x), top: Math.max(0,y), right: Math.min(innerWidth,right), bottom: Math.min(innerHeight,bottom),
        }, opts.describe) : undefined;
        const info = { tag: el.tagName.toLowerCase(), inViewport, coveredBy, visible: injected.elementState(el, "visible", frameVisible).matches,
          text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, opts.limit) };
        if (!opts.details) return info;
        const state = [];
        for (let node: Element | null = el; node && state.length < 4; node = node.parentElement) {
          const row: Record<string, string | boolean> = { tag: node.tagName.toLowerCase() };
          for (const key of ['class','aria-checked','aria-selected','aria-pressed','aria-current','aria-expanded','aria-disabled','data-state']) {
            const value = node.getAttribute(key);
            if (value) row[key] = value.trim().replace(/\s+/g, ' ').slice(0, 200);
          }
          if (node.matches(':disabled')) row.disabled = true;
          if (node.matches('input[type=checkbox],input[type=radio]')) row.checked = (node as HTMLInputElement).checked;
          state.push(row);
        }
        const linkOrigin = el instanceof HTMLAnchorElement && /^https?:$/.test(el.protocol) ? el.origin : undefined;
        return { ...info, rect: { x, y, width, height }, state, linkOrigin };
      }, { details, limit: Find.Name, engine: Find.RefEngine, describe: details || quick });
      if (!e) return out;
      out.tag = e.tag; out.visible = e.visible;
      out.inViewport = e.inViewport;
      if (e.coveredBy) { out.centerCovered = true; out.coveredBy = e.coveredBy; }
      if ('rect' in e) { out.rect = e.rect; out.state = e.state; out.linkOrigin = e.linkOrigin; }
      if (!out.name && e.text) out.text = e.text;
    } catch {}
    if (quick) return out;
    mark?.('metadata');
    out.portable = await Finder.portable(loc, out);
    mark?.('portable');
    out.selector = out.portable?.role
      ? `internal:role=${out.role}[name=${Rewrite.q(out.name, true)}]`
      : out.portable?.text ? `internal:text=${Rewrite.q(out.portable.text, true)}`
      : out.portable?.selector ?? await Finder.unique(loc, out);
    out.selectorUnique = !!out.selector;
    mark?.('selector');
    const context = loc.locator(Find.Context);
    const contextRef = await Refs.issue(context);
    if (contextRef) {
      const parent = await Refs.read(await Refs.loc(loc.page(), contextRef), ({ elements: [el] }) => ({ tag: el.tagName.toLowerCase(), name: el.getAttribute('aria-label') || undefined, text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) }), null);
      if (parent) out.context = { ...parent, ref: contextRef };
    }
    return out;
  }

  private static async unique(loc: Locator, d: Params): Promise<string | undefined> {
    const page = loc.page();
    const options: string[] = [];
    try { options.push((await loc.normalize() as unknown as { _selector: string })._selector); } catch {}
    const base = (loc as unknown as { _selector?: string })._selector;
    if (base) options.push(base);
    for (const s of options) {
      if (s && d.ref && await Refs.issue(page.locator(s)) === d.ref) return s;
    }
    return undefined;
  }

  /** Returns a locator expression that can be reconstructed in another document. */
  private static async portable(loc: Locator, d: Params): Promise<{ role: string; name: string } | { selector: string } | { text: string } | undefined> {
    const page = loc.page();
    if (!d.ref) return;
    // A strict ref lookup verifies uniqueness and identity together. No element
    // handles are transferred to the page, including for the exact text check.
    const info = await Refs.read(loc, ({ elements: [el] }, desc) => {
      const attrs: string[] = [];
      for (const key of ['id','data-testid','name']) {
        const attr = el.getAttribute(key);
        if (attr) attrs.push('[' + key + '=' + JSON.stringify(attr) + ']');
      }
      const isValue = /^(INPUT|TEXTAREA)$/.test(el.tagName) && (el as HTMLInputElement).value === desc.name;
      const label = desc.text && !(el as HTMLElement).isContentEditable &&
        !el.closest('input,textarea,select,[role="textbox"]') && !el.querySelector('input,textarea,select,[contenteditable]') &&
        getComputedStyle(el).cursor === 'pointer' && (el.textContent ?? '').replace(/\s+/g, ' ').trim() === desc.text;
      return { attrs, isValue, label };
    }, { name: d.name, text: d.visible && d.text?.length <= 48 && ['div','span','li'].includes(d.tag) ? d.text : undefined });
    if (!info) return;
    if (d.role && d.name && !info.isValue) {
      const role = page.getByRole(d.role as never, { name: d.name, exact: true });
      if (await Refs.issue(role) === d.ref) return { role: d.role, name: d.name };
    }
    for (const selector of info.attrs) {
      if (await Refs.issue(page.locator(selector)) === d.ref) return { selector };
    }
    if (info.label && await Refs.issue(page.getByText(d.text, { exact: true })) === d.ref) return { text: d.text };
  }
}
