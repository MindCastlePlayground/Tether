import type { Page } from 'playwright-core';
import { z } from 'zod';
import { Action, type Params } from './protocol.js';

const name = z.string().min(1).max(200);
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/);
const pressKey = z.enum(['Enter','Escape','Tab','Shift+Tab','Space','ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown','Backspace','Delete']);
const step = z.object({
  op: z.enum(['fill', 'click', 'press', 'hover', 'wait', 'read']),
  role: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional(),
  name: name.optional(), label: name.optional(), text: name.optional(),
  selector: z.string().min(1).max(500).optional(),
  key: pressKey.optional(), input: key.optional(), as: key.optional(), hidden: z.boolean().optional(), contains: z.literal(true).optional(),
}).strict().refine(s =>
  [s.role, s.label, s.text, s.selector].filter(v => v !== undefined).length === 1 &&
  (s.role !== undefined) === (s.name !== undefined) &&
  (s.op === 'press') === (s.key !== undefined) &&
  (s.op === 'fill') === (s.input !== undefined) &&
  (s.op === 'read') === (s.as !== undefined) && (s.hidden === undefined || s.op === 'wait') &&
  (!s.contains || (s.op === 'wait' && !!s.text && !s.hidden)) &&
  !/>>|^\s*(?:[a-z][a-z0-9_:-]*\s*=|\/\/)/i.test(s.selector ?? '')
);

export type PortableStep = z.infer<typeof step>;

export class Portable {
  static readonly PressKey = pressKey;
  static readonly Step = step;
  static readonly Key = key;
  static readonly Timeout = 5000;
  static readonly ReadLimit = 600;
  static readonly Inputs = z.record(key, z.string().max(16000));
  static readonly Batch = z.object({
    sessionId: z.string().min(1), pageId: z.string().min(1), seq: z.number().int().positive(),
    steps: z.array(step).min(1).max(64).optional(), continue: z.literal(true).optional(),
    inputs: Portable.Inputs.optional(), next: z.string().trim().min(1).max(400).optional(),
    origin: z.string().max(1024).optional(),
  }).strict().refine(p => !!p.steps !== !!p.continue);

  static keys(steps: PortableStep[]): string[] {
    return [...new Set(steps.flatMap(s => s.input ? [s.input] : []))];
  }

  static action(s: PortableStep): Action {
    if (s.op === 'click' || s.op === 'press' || s.op === 'hover') return Action.Click;
    if (s.op === 'fill') return Action.Fill;
    return Action.Observe;
  }

  static async perform(page: Page, s: PortableStep, value?: string): Promise<Params> {
    const loc = s.role ? page.getByRole(s.role as Parameters<Page['getByRole']>[0], { name: s.name, exact: true })
      : s.label ? page.getByLabel(s.label, { exact: true })
      : s.contains ? page.getByText(s.text!).first()
      : s.text ? page.getByText(s.text, { exact: true }) : page.locator(s.selector!);
    const opts = { timeout: Portable.Timeout };
    try {
      switch (s.op) {
        case 'wait':
          await loc.waitFor({ ...opts, state: s.hidden ? 'hidden' : 'visible' });
          return { sideEffect: 'none' };
        case 'read': {
          const text = await loc.innerText(opts);
          return { sideEffect: 'none', text: text.slice(0, Portable.ReadLimit), truncated: text.length > Portable.ReadLimit };
        }
        case 'press':
        case 'hover':
        case 'click':
          if (s.op === 'press') await loc.press(s.key!, opts);
          else if (s.op === 'hover') await loc.hover(opts);
          else await loc.click(opts);
          break;
        case 'fill': await loc.fill(value!, opts); break;
      }
      return { sideEffect: 'applied' };
    } catch (err) {
      // Playwright call logs may contain field values and page text.
      if (/^(?:locator\.\w+: )?(?:Error: )?strict mode violation:/.test((err as Error).message))
        return { error: 'selector_ambiguous', sideEffect: 'none' };
      if (Portable.action(s) !== Action.Observe)
        return { error: 'outcome_unknown', sideEffect: 'possible' };
      return { error: (err as Error).name === 'TimeoutError' ? 'condition_timeout' : 'read_failed', sideEffect: 'none' };
    }
  }
}
