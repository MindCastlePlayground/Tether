import type { Locator } from 'playwright-core';
import { Refs } from './refs.js';

type StateKey = 'selected' | 'checked' | 'pressed' | 'expanded' | 'current' | 'disabled';
type State = Partial<Record<StateKey, boolean | 'mixed' | 'page' | 'step' | 'location' | 'date' | 'time'>>;
type Sample = { semantic: State; styles: string[]; classes: number }[];

/** A bounded read of the clicked node. Only fixed state names and values leave the selector world. */
export class Feedback {
  static readonly timeoutMs = 250;

  static origin(url: string): string | undefined {
    try {
      const { protocol, origin, username, password } = new URL(url);
      if ((protocol === 'https:' || protocol === 'http:') && !username && !password) return origin;
    } catch {}
  }

  static read(loc: Locator, url: string, origin: string): Promise<Sample | null | undefined> {
    return Refs.read(loc, ({ elements: [element] }, expected) => {
      try {
        if (window.origin !== expected.origin || location.origin !== expected.origin) return;
        if (window.top?.location.href !== expected.url) return null;
      } catch { return; }

      const rows: Sample = [];
      let node: Element | null = element;
      for (let depth = 0; node && depth < 3; depth++) {
        const semantic: State = {};
        for (const key of ['selected', 'checked', 'pressed', 'expanded', 'current', 'disabled'] as const) {
          const value = node.getAttribute(`aria-${key}`)?.trim().toLowerCase();
          if (value === 'true' || value === 'false') semantic[key] = value === 'true';
          else if (value === 'mixed' && (key === 'checked' || key === 'pressed')) semantic[key] = value;
          else if (key === 'current' && (value === 'page' || value === 'step' || value === 'location' || value === 'date' || value === 'time'))
            semantic[key] = value;
        }
        if (node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio'))
          semantic.checked = node.type === 'checkbox' && node.indeterminate ? 'mixed' : node.checked;
        if (node instanceof HTMLOptionElement) semantic.selected = node.selected;
        if (node instanceof HTMLDetailsElement) semantic.expanded = node.open;
        if (node.matches(':disabled')) semantic.disabled = true;

        const styles = new Set<string>();
        for (const token of node.classList) {
          const name = token.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
          if (/(?:^|[-_])(?:not|no|non|false|off)(?:$|[-_])/.test(name)) continue;
          const marker = /(?:^|[-_])(selected|checked|pressed|expanded|current|active|chosen|highlight(?:ed)?|disabled)(?:$|(?:--|__)[a-z\d_-]+$)/.exec(name)?.[1];
          if (marker) styles.add(marker === 'highlight' ? 'highlighted' : marker);
        }
        rows.push({ semantic, styles: [...styles].sort(), classes: node.classList.length });
        const root: Node = node.getRootNode();
        node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
      }
      return rows;
    }, { url, origin });
  }

  static describe(before: Sample, after: Sample) {
    const semantic = after.flatMap((row, depth) => {
      const state = Object.fromEntries(Object.keys({ ...before[depth]?.semantic, ...row.semantic })
        .map(key => [key, row.semantic[key as StateKey] ?? null]));
      return Object.keys(state).length ? [{ depth, ...state }] : [];
    });
    const styles = after.flatMap<{depth:number; added?:string[]; removed?:string[]; classDelta?:number}>((row, depth) => {
      const previous = before[depth]?.styles ?? [];
      const added = row.styles.filter(marker => !previous.includes(marker));
      const removed = previous.filter(marker => !row.styles.includes(marker));
      if (added.length || removed.length) return [{ depth, ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}) }];
      // Unknown class names may include page data. Report only a count change.
      const classDelta = row.classes - (before[depth]?.classes ?? row.classes);
      return classDelta ? [{ depth, classDelta }] : [];
    });
    if (semantic.length || styles.length) return { ...(semantic.length ? { semantic } : {}), ...(styles.length ? { styles } : {}) };
  }
}
