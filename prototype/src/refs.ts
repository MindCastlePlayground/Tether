import { randomUUID } from 'node:crypto';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { Find } from './protocol.js';

/** Document-owned weak references. No DOM attributes or page content are changed. */
export class Refs {
  private static contexts = new WeakMap<BrowserContext, Promise<void>>();
  private static scopes = new WeakMap<Page, Map<string, string>>();
  private static frame = ' >> internal:control=enter-frame >> ';
  private static engine = (key: string) => ({
    // This runs in the selector world. Never read a covered frame's document,
    // a form value, a URL or arbitrary page text to describe an obstruction.
    cover(el: Element, bounds: {left:number; top:number; right:number; bottom:number}, describe: boolean) {
      const { left, top, right, bottom } = bounds;
      if (right <= left || bottom <= top) return;
      const root = el.getRootNode();
      const at = (x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return root instanceof ShadowRoot && hit === root.host ? root.elementFromPoint(x, y) ?? hit : hit;
      };
      const hit = at((left + right) / 2, (top + bottom) / 2);
      if (hit && (el.contains(hit) || (root instanceof ShadowRoot && hit === root.host) ||
        hit.closest('label')?.control === el)) return;
      if (!hit) return { kind: 'unknown' };
      let blocker = hit;
      for (let node: Element | null = hit; node && !node.contains(el); node = node.parentElement) {
        if (node.matches('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],iframe')) {
          blocker = node;
          break;
        }
        if (getComputedStyle(node).position === 'fixed') blocker = node;
      }
      const dialog = blocker.matches('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]');
      const frame = blocker instanceof HTMLIFrameElement;
      const fixed = getComputedStyle(blocker).position === 'fixed';
      const kind = dialog ? 'dialog' : frame ? 'frame' : fixed ? 'layer' : 'element';
      const modal = dialog && blocker.matches(':modal,[aria-modal=true]');
      const box = fixed ? blocker.getBoundingClientRect() : undefined;
      const full = box && box.left <= 0 && box.top <= 0 &&
        box.right >= (visualViewport?.width ?? innerWidth) - 1 &&
        box.bottom >= (visualViewport?.height ?? innerHeight) - 1;
      const covers = (modal || frame || full) && !blocker.contains(el) &&
        [0.1, 0.9].every(dx => [0.1, 0.9].every(dy =>
          blocker.contains(at(left + (right-left)*dx, top + (bottom-top)*dy))));
      let title: string | null = null;
      if (describe && (dialog || frame || covers)) {
        title = blocker.getAttribute('aria-label');
        const scope = blocker.getRootNode() as Document | ShadowRoot;
        if (!title) {
          // Only a labelled heading. Do not copy arbitrary text from a modal body.
          for (const id of (blocker.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).slice(0, 4)) {
            const label = id && scope.getElementById(id);
            if (label && label.matches('h1,h2,h3,h4,h5,h6,[role=heading]') &&
                !label.matches('[contenteditable]') &&
                !label.querySelector('input,select,textarea,[contenteditable]')) {
              title = (label as HTMLElement).innerText;
              if (title) break;
            }
          }
        }
        if (!title && (dialog || frame)) title = blocker.getAttribute('title');
      }
      const name = title?.replace(/\s+/g,' ').trim().slice(0,80);
      return { kind, ...(name ? {name} : {}), ...(covers ? {blocking:true} : {}) };
    },
    query(root: Document | Element, ref: string) { return this.queryAll(root, ref)[0] ?? null; },
    queryAll(root: Document | Element, ref: string) {
      const doc = root.ownerDocument ?? root;
      const state = (doc as any)[Symbol.for(key)];
      const el = state?.items.get(ref)?.deref();
      return el?.isConnected && el.ownerDocument === doc && (root === doc || root.contains(el)) ? [el] : [];
    },
  });

  private static async ready(page: Page): Promise<void> {
    const context = page.context();
    let ready = Refs.contexts.get(context);
    if (!ready) {
      // Playwright 1.64 does not copy global selector engines to an existing CDP
      // default context. Register on the owned context, including TabTransport.
      const channel = (context as unknown as { _channel: { registerSelectorEngine(p: unknown, o: unknown): Promise<void> } })._channel;
      ready = channel.registerSelectorEngine({ selectorEngine: { name: Find.RefEngine, source: `(${Refs.engine.toString()})(${JSON.stringify(Find.RefKey)})`, contentScript: true } }, { timeout: 0 });
      Refs.contexts.set(context, ready);
    }
    await ready;
  }

  static async loc(page: Page, ref: string): Promise<Locator> {
    await Refs.ready(page);
    return page.locator(`${Refs.scopes.get(page)?.get(ref) ?? ''}${Find.RefEngine}=${ref}`);
  }

  /** Read in the same selector world that owns the ref, without adopting a DOM handle. */
  static async read<A, R>(loc: Locator, fn: (ctx: {
    elements: Element[]; frameVisible: boolean;
    injected: {
      elementState(el: Element, state: string, frameVisible: boolean): { matches: boolean };
      _engines: Map<string, ReturnType<typeof Refs.engine>>;
    };
  }, arg: A) => R, arg: A): Promise<R | undefined> {
    const page = loc.page();
    const frame = (page as any)._connection.toImpl(page.mainFrame());
    const selector = (loc as unknown as { _selector: string })._selector;
    const resolved = await frame.selectors.callOnSelector({ selector, strict: true }, fn, arg);
    return resolved?.result;
  }

  static async issue(loc: Locator): Promise<string | undefined> {
    try {
      await Refs.ready(loc.page());
      const selector = (loc as unknown as { _selector: string })._selector;
      if (typeof selector !== 'string' || !selector) return;
      const result = await Refs.resolve(loc.page(), selector);
      const ref = result[0]?.[1];
      if (ref) Refs.remember(loc.page(), selector, [ref]);
      return ref;
    } catch { return undefined; }
  }

  static async batch(page: Page, refs: string[], scope?: Locator): Promise<Map<string, string>> {
    if (!refs.length) return new Map();
    await Refs.ready(page);
    const selector = scope ? (scope as unknown as { _selector: string })._selector : 'body,frameset';
    const pairs = await Refs.resolve(page, selector, refs);
    Refs.remember(page, selector, pairs.map(([, ref]) => ref));
    return new Map(pairs);
  }

  /** Pin a bounded candidate list in one read. Only the read path permits
   * multiple matches. Interaction resolution remains strict. */
  static async candidates(loc: Locator, caption?: string): Promise<string[]> {
    const page = loc.page();
    await Refs.ready(page);
    const selector = (loc as unknown as { _selector: string })._selector;
    const pairs = await Refs.resolve(page, selector, undefined, { max: Find.Candidates, caption });
    const refs = pairs.map(([, ref]) => ref);
    Refs.remember(page, selector, refs);
    return refs;
  }

  /** Search names in the selector world, including icon buttons and pointer-only
   * controls that an ARIA tree represents as a bare text line without a ref. */
  static async labels(scope: Locator, terms: string[], exact: boolean) {
    const page = scope.page();
    const rootRef = await Refs.issue(scope);
    if (!rootRef) return;
    const root = await Refs.loc(page, rootRef);
    const result = await Refs.read(root, ({ injected, elements: [el], frameVisible }: any, cfg) => {
      const normal = (value: string) => {
        const text = value.replace(/\s+/g, ' ').trim();
        return cfg.exact ? text : text.toLowerCase();
      };
      const terms = cfg.terms.map(normal);
      const nodes: Element[] = injected.querySelectorAll(injected.parseSelector('css=*'), el);
      const matches: { node: Element; label: string }[] = [];
      const owners = new Map<Element, string>();
      const interactive = 'a[href],button,input,textarea,select,option,summary,label,[onclick],[tabindex],[contenteditable=true]';
      for (const node of nodes) {
        const role = injected.utils.getAriaRole(node);
        const custom = !role || role === 'generic' || role === 'presentation' || role === 'none';
        if (custom && !node.matches('[aria-label],[aria-labelledby],[title],[onclick],[tabindex]')) {
          if (!(node instanceof HTMLElement) || getComputedStyle(node).cursor !== 'pointer') continue;
          if (node.parentElement && getComputedStyle(node.parentElement).cursor === 'pointer') continue;
        }
        const text = injected.utils.getElementAccessibleNameText(node, false) || node.getAttribute('aria-label') ||
          node.getAttribute('title') || (custom && node instanceof HTMLElement && !node.isContentEditable &&
            !node.matches('input,textarea,select') && node.innerText);
        if (!text) continue;
        const label = normal(text);
        if (cfg.exact ? label !== terms[0] : !terms.every((term: string) => label.includes(term))) continue;
        if (!injected.elementState(node, 'visible', frameVisible).matches) continue;
        // A title or image can repeat the owning control's full label.
        // Preserve independent descendants and all same-name sibling controls.
        const explicit = node.matches(interactive) || (!custom && role !== 'img');
        const pointer = getComputedStyle(node).cursor === 'pointer';
        const independent = explicit || (pointer && node.parentElement && getComputedStyle(node.parentElement).cursor !== 'pointer');
        if (!independent) {
          let parent = node.parentElement, repeated = false;
          for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
            if (owners.has(parent)) { repeated = owners.get(parent) === label; break; }
            if (parent.matches(interactive) || parent.hasAttribute('role')) break;
          }
          if (repeated) continue;
        }
        if (explicit || pointer) owners.set(node, label);
        matches.push({ node, label });
      }
      if (!cfg.exact && matches.length > cfg.max) {
        // A small caption may sit inside a longer accessible name. Keep exact
        // labels and captions ahead of noisy substring hits in a limited list.
        const phrase = terms.join(' ');
        const ranked = matches.map(item => {
          const { node, label } = item;
          const caption = normal(node.textContent ?? '');
          const rank = label === phrase ? 0 : caption === phrase ? 1 : 2;
          return { item, rank };
        }).sort((a, b) => a.rank - b.rank || a.item.label.length - b.item.label.length);
        for (let i = 0; i < cfg.max; i++) matches[i] = ranked[i].item;
      }
      const state = (document as any)[Symbol.for(cfg.key)];
      const refs: string[] = matches.slice(0, cfg.max).map(({node}) => state.issue(node));
      while (state.items.size > cfg.limit) state.items.delete(state.items.keys().next().value);
      return { count: matches.length, refs };
    }, {terms, exact, key: Find.RefKey, max: Find.Candidates, limit: Find.RefLimit});
    if (!result) return;
    Refs.remember(page, (root as unknown as { _selector: string })._selector, result.refs);
    return { root, ...result };
  }

  private static remember(page: Page, selector: string, refs: string[]): void {
    const cut = selector.lastIndexOf(Refs.frame);
    if (cut < 0) return;
    let scopes = Refs.scopes.get(page);
    if (!scopes) { scopes = new Map(); Refs.scopes.set(page, scopes); }
    for (const ref of refs) {
      scopes.delete(ref);
      scopes.set(ref, selector.slice(0, cut + Refs.frame.length));
    }
    while (scopes.size > Find.RefLimit) scopes.delete(scopes.keys().next().value!);
  }

  // Local Playwright adapter: execute against the same injected selector context
  // that owns the ARIA refs. No element handles cross the CDP bridge.
  private static async resolve(page: Page, selector: string, refs?: string[], list?: { max: number; caption?: string }): Promise<[string, string][]> {
    const connection = (page as any)._connection;
    const frame = connection.toImpl(page.mainFrame());
    const resolved = await frame.selectors.callOnSelector({ selector, strict: !list }, ({ injected, elements, frameVisible }: any, cfg: any) => {
      // Registration does not update a utility context already created by ARIA.
      if (!injected._engines.has(cfg.name)) injected._engines.set(cfg.name, injected.eval(`(${cfg.engine})`)(cfg.key));
      if (cfg.list) {
        const { max, caption } = cfg.list;
        if (caption && elements.length > max) {
          const normal = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
          const term = normal(caption);
          const exact: Element[] = [], rest: Element[] = [];
          for (const el of elements) {
            const match = normal(el.textContent ?? '') === term && injected.elementState(el, 'visible', frameVisible).matches;
            (match ? exact : rest).push(el);
          }
          elements = exact.concat(rest);
        }
        elements = elements.slice(0, max);
      }
      const pairs: [string, Element][] = cfg.refs
        ? cfg.refs.flatMap((ref: string) => injected.querySelectorAll(injected.parseSelector(`aria-ref=${ref}`), document).map((el: Element) => [ref, el]))
        : elements.map((el: Element) => ['', el]);
      const key = Symbol.for(cfg.key);
      const out: [string, string][] = [];
      for (const [source, el] of pairs) {
        const doc = el.ownerDocument as any;
        let state = doc[key];
        if (!state) {
          state = { prefix: cfg.prefix, next: 0, ids: new WeakMap(), items: new Map() };
          state.issue = function(element: Element) {
            let id = this.ids.get(element);
            if (!id) { id = this.prefix + 'e' + ++this.next; this.ids.set(element, id); }
            this.items.delete(id);
            this.items.set(id, new WeakRef(element));
            return id;
          };
          Object.defineProperty(doc, key, { value: state });
        }
        if (!el.isConnected) continue;
        out.push([source, state.issue(el)]);
      }
      const state = (document as any)[key];
      if (state && state.items.size > cfg.limit) {
        for (const [id, item] of state.items) if (!(item as WeakRef<Element>).deref()?.isConnected) state.items.delete(id);
        while (state.items.size > cfg.limit) state.items.delete(state.items.keys().next().value);
      }
      return out;
    }, { refs, list, key: Find.RefKey, name: Find.RefEngine, engine: Refs.engine.toString(), prefix: `t${randomUUID().replaceAll('-', '')}`, limit: Find.RefLimit });
    return resolved?.result ?? [];
  }
}
