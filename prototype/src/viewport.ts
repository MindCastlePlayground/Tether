import type { Page } from 'playwright-core';
import { Find, Limit, Method, type Forward, type Params } from './protocol.js';
import { Refs } from './refs.js';

/** Both formats share one map of viewport controls, in CSS pixels. */
export class Viewport {
  static async read(page: Page, p: Params, forward: Forward): Promise<Params> {
    const root = await Refs.issue(page.locator(':root'));
    if (!root) throw Error('viewport_changed');
    const loc = await Refs.loc(page, root);
    const map = await Refs.read(loc, ({ elements, injected }: any, cfg) => {
      if (!elements.length) return;
      const state = (document as any)[Symbol.for(cfg.key)];
      const vv = visualViewport;
      const x = vv?.offsetLeft ?? 0, y = vv?.offsetTop ?? 0;
      const width = vv?.width ?? innerWidth, height = vv?.height ?? innerHeight;
      const viewport = { width, height, pageX: scrollX + x, pageY: scrollY + y, dpr: devicePixelRatio };
      const native = 'a[href],button,input:not([type=hidden]),textarea,select,summary,label,[onclick],[tabindex],[contenteditable=true],iframe,canvas';
      const role = /^(button|link|tab|checkbox|radio|switch|combobox|textbox|searchbox|option|menuitem|menuitemcheckbox|menuitemradio|slider|spinbutton|treeitem)$/;
      const nodes: Element[] = injected.querySelectorAll(injected.parseSelector('css=*'), document);
      const candidates: { el: Element; item: Params; rank: number }[] = [];
      const named = new Map<Element, string>();
      const terms: string[] = cfg.match.map((term: string) => term.toLowerCase());
      for (const el of nodes) {
        if (!el.isConnected || !(el instanceof HTMLElement) || el.matches('html,body,script,style,meta,link,head')) continue;
        const rect = el.getBoundingClientRect();
        const left = Math.max(0, rect.left - x), top = Math.max(0, rect.top - y);
        const right = Math.min(width, rect.right - x), bottom = Math.min(height, rect.bottom - y);
        if (right <= left || bottom <= top) continue;
        const style = getComputedStyle(el);
        if (style.visibility !== 'visible' || style.opacity === '0') continue;
        const actionable = el.matches(native) || role.test(el.getAttribute('role') ?? '');
        if (!actionable && (style.cursor !== 'pointer' || (el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer'))) continue;
        const covered = injected._engines.get(cfg.engine).cover(el, {
          left: left + x, top: top + y, right: right + x, bottom: bottom + y
        }, true);
        const tag = el.tagName.toLowerCase();
        const editable = el.isContentEditable || el.matches('input,textarea,select');
        const label = injected.utils.getElementAccessibleNameText(el, false) ||
          el.getAttribute('placeholder') || el.title || (!editable && (el.innerText || el.querySelector('img')?.alt)) || '';
        const name = label.replace(/\s+/g, ' ').trim();
        if (terms.length && !terms.some(term => name.toLowerCase().includes(term))) continue;
        // A pointer-styled wrapper inside a named control may only repeat its label.
        if (!actionable && name && el.parentElement && named.get(el.parentElement) === name) continue;
        named.set(el, name);
        const item: Params = {
          role: injected.utils.getAriaRole(el) || tag, name: name.slice(0, 92),
          box: [left, top, right - left, bottom - top].map(Math.round)
        };
        if (covered) { item.centerCovered = true; item.coveredBy = covered; }
        if (el.matches(':disabled,[aria-disabled=true]')) item.disabled = true;
        if (el.matches('input[type=checkbox],input[type=radio]')) item.checked = (el as HTMLInputElement).checked;
        for (const attr of ['checked','pressed','selected','expanded','current']) {
          const v = el.getAttribute('aria-' + attr);
          if (v) item[attr] = v === 'true' ? true : v === 'false' ? false : v.slice(0, 24);
        }
        if (el.hasAttribute('data-state')) item.state = el.getAttribute('data-state')?.slice(0, 40);
        // Keep styling evidence separate from explicit accessibility states.
        const markers = [...el.classList].filter(token =>
          /(?:^|[-_])(?:is[-_]?)?(?:selected|checked|active|disabled|current|chosen|expanded)(?:$|[-_])/i.test(token.replace(/([a-z])([A-Z])/g, '$1-$2'))
        ).slice(0, 3).map(token => token.slice(0, 48));
        if (markers.length) item.markers = markers;
        if (document.activeElement === el) item.focused = true;
        // DOM order can consume the budget in a sidebar. Prefer labelled,
        // unobscured choices, then sort the final selection in reading order.
        const signal = item.focused || item.markers || item.current || item.selected !== undefined ||
          item.pressed !== undefined || item.checked !== undefined || item.expanded !== undefined;
        const rank = (covered ? 8 : 0) + (name ? 0 : 4) +
          (signal || role.test(item.role) && item.role !== 'link' ? 0 : item.role === 'link' ? 2 : 1);
        candidates.push({ el, item, rank });
      }
      const position = (a: typeof candidates[number], b: typeof candidates[number]) =>
        a.item.box[1] - b.item.box[1] || a.item.box[0] - b.item.box[0];
      const controls: Params[] = [];
      let size = 2;
      // Apply the character budget by priority before restoring spatial order.
      // Only whole controls are emitted, never a partial reference.
      for (const { el, item } of candidates.sort((a,b) => a.rank - b.rank || position(a,b))) {
        if (controls.length === cfg.max || size >= cfg.maxChars) break;
        const control = { ref: state.issue(el), ...item };
        const cost = JSON.stringify(control).length + (controls.length ? 1 : 0);
        if (size + cost > cfg.maxChars) continue;
        controls.push(control);
        size += cost;
      }
      controls.sort((a,b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
      while (state.items.size > cfg.limit) state.items.delete(state.items.keys().next().value);
      const truncated = candidates.length > controls.length;
      if (!cfg.vision) return { viewport, controls, truncated };
      const ratio = devicePixelRatio * (vv?.scale ?? 1);
      const root = document.documentElement;
      const leftGutter = Math.max(0, root.clientLeft - (parseFloat(getComputedStyle(root).borderLeftWidth) || 0));
      return { viewport, controls, truncated, raster: {
        sourceWidth: Math.max(1, Math.round(width * ratio)),
        sourceHeight: Math.max(1, Math.round(height * ratio)),
        left: Math.round(leftGutter * ratio)
      } };
    }, { key: Find.RefKey, engine: Find.RefEngine, limit: Find.RefLimit, vision: p.view === 'vision', max: 64, maxChars: p.maxChars ?? Find.Chars,
      match: p.match === undefined ? [] : Array.isArray(p.match) ? p.match : [p.match] });
    if (!map) throw Error('viewport_changed');
    const { raster, ...view } = map;
    const result: Params = { view: p.view, ...view, sideEffect: 'none' };
    if (map.controls.length && map.controls.every((c: Params) => c.centerCovered))
      result.hint = 'All returned control centers are covered. Inspect the overlay before acting. Pause on this page for human verification.';
    if (p.view === 'layout') return result;
    const { width, height, pageX, pageY, dpr } = map.viewport;
    if (!(width > 0 && height > 0 && dpr > 0)) throw Error('viewport_unavailable');
    const scale = Math.min(1, 1280 / Math.max(width, height)) / dpr;
    let data: string | undefined;
    try {
      const capture = await forward(Method.CDP, {
        clientId: p.clientId, sessionId: p.sessionId, pageId: p.pageId,
        expectedOrigin: p.origin, method: 'Page.captureScreenshot',
        // Native capture keeps the tab's surface intact. Older extensions
        // still use the bounded viewport clip in params below.
        viewportImage: { ...raster, width: Math.max(1, Math.round(width * scale * dpr)),
          height: Math.max(1, Math.round(height * scale * dpr)) },
        params: { format: 'jpeg', quality: 72, fromSurface: true, captureBeyondViewport: false,
          clip: { x: pageX, y: pageY, width, height, scale } }
      });
      if (typeof capture?.data !== 'string' || !capture.data.startsWith('/9j/')) throw Error('image_unavailable');
      data = capture.data;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'image_timeout') throw error;
    }
    if ((data?.length ?? 0) + Buffer.byteLength(JSON.stringify(result)) > Limit.Frame - 1024) throw Error(Limit.Payload);
    const same = await Refs.read(loc, ({elements}, v) => !!elements.length &&
      scrollX + (visualViewport?.offsetLeft ?? 0) === v.pageX && scrollY + (visualViewport?.offsetTop ?? 0) === v.pageY &&
      (visualViewport?.width ?? innerWidth) === v.width && (visualViewport?.height ?? innerHeight) === v.height &&
      devicePixelRatio === v.dpr, map.viewport);
    if (!same) throw Error('viewport_changed');
    if (!data) {
      // The control map was requested alongside the image. Keep the failure
      // explicit and never substitute a screenshot from a different surface.
      return { ...result, error:'image_timeout',
        hint: 'No image received. These controls were sampled before the timeout. Refresh with layout or locate before acting.' };
    }
    return { ...result, image: { type: 'image', mimeType: 'image/jpeg', data } };
  }
}
