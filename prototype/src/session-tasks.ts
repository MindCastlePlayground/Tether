import { randomUUID } from 'node:crypto';
import { Action, Method, type Params } from './protocol.js';
import { TaskStore, type TaskState } from './task-store.js';
import { Portable, type PortableStep } from './portable.js';
import { PlaywrightExport } from './playwright-export.js';

type Grant = { clientId: string; sessionId: string; pageId: string };
type Live = Grant & { taskId: string; state: TaskState };
type Runner = (step: PortableStep, value?: string) => Promise<Params>;

/** One recorder per authenticated identity. Only the owning connection can use a live grant. */
export class SessionTasks {
  private live = new Map<string, Live>();
  private pending = new Map<string, Params>();
  private busy = new Set<string>();
  constructor(private store: TaskStore) {}

  static notes(p: Params): Params {
    const notes: Params = {};
    for (const key of ['goal', 'rules', 'next']) {
      if (p[key] === undefined) continue;
      const value = TaskStore.Note.safeParse(p[key]);
      if (!value.success) throw Error('invalid_params');
      notes[key] = value.data;
    }
    return notes;
  }

  private key(p: Params): string { return JSON.stringify([p.clientId, p.sessionId, p.pageId]); }
  tracked(p: Params): boolean { return this.live.has(this.key(p)); }
  private save(task: Live): void { this.store.save(task.taskId, task.state); }
  private origin(url?: string): string | undefined {
    if (url && /^https?:\/\//i.test(url)) return new URL(url).origin;
  }

  grant(clientId: string, p: Params, result: Params): Params {
    const key = clientId + '/' + (result.pendingId ?? p.pendingId);
    if (result.status === 'pending') {
      if (result.pendingId && !this.pending.has(key)) this.pending.set(key, SessionTasks.notes(p));
      return result;
    }
    const notes = this.pending.get(key) ?? SessionTasks.notes(p);
    this.pending.delete(key);
    const page = result.pages?.[0];
    if (result.status !== 'approved' || !page?.pageId || !result.sessionId) return result;
    const grant = { clientId, sessionId: result.sessionId, pageId: page.pageId };
    const task = this.live.get(this.key(grant)) ?? this.create(grant, this.origin(page.url), notes);
    return { ...result, taskId: task.taskId };
  }

  private create(grant: Grant, origin?: string, notes: Params = {}): Live {
    const task: Live = { ...grant, taskId: randomUUID().replaceAll('-', '').slice(0, 16),
      state: { version: 1, origin, steps: [], ...notes } };
    this.live.set(this.key(task), task);
    if (Object.keys(notes).length) this.save(task);
    return task;
  }

  newPage(p: Params, result: Params): Params {
    if (!result.pageId || result.error) return result;
    const grant = { clientId: p.clientId, sessionId: p.sessionId, pageId: result.pageId };
    const task = this.create(grant, this.origin(result.url));
    return { ...result, taskId: task.taskId };
  }

  drop(clientId: string, sessionId?: string, pageId?: string): void {
    for (const [key, t] of this.live) {
      if (t.clientId === clientId && (!sessionId || t.sessionId === sessionId) && (!pageId || t.pageId === pageId))
        this.live.delete(key);
    }
    if (!sessionId) for (const key of this.pending.keys()) if (key.startsWith(clientId + '/')) this.pending.delete(key);
  }

  private lookup(id: string): { state: TaskState; active?: Live } {
    if (!TaskStore.Id.safeParse(id).success) throw Error('invalid_task_id');
    const active = [...this.live.values()].find(t => t.taskId === id);
    return { active, state: active?.state ?? this.store.load(id) };
  }

  resume(clientId: string, p: Params, nextSeq: (session: string) => number, url?: string): Params {
    if (p.op === 'tasks') {
      const offset = p.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('invalid_params');
      const live = [...this.live.values()].filter(t => t.clientId === clientId).reverse();
      const ids = [...new Set(live.map(t => t.taskId).concat(this.store.list()))];
      const page = ids.slice(offset, offset + 8);
      const goals: Record<string, string> = {};
      for (const id of page) {
        const goal = this.lookup(id).state.goal;
        if (goal) goals[id] = goal.slice(0, 60);
      }
      return { ids: page, goals, nextOffset: ids.length > offset + 8 ? offset + 8 : null };
    }
    const { taskId } = p;
    const found = this.lookup(taskId);
    const state = found.state;
    let active = found.active;
    if (this.busy.has(taskId) || (active && active.clientId !== clientId)) throw Error('task_busy');
    const notes = SessionTasks.notes(p);
    if (p.sessionId || p.pageId) {
      if (!p.sessionId || !p.pageId || !url) throw Error('invalid_params');
      const grant = { clientId, sessionId: p.sessionId, pageId: p.pageId };
      const current = this.live.get(this.key(grant));
      if (current !== active && (active || current?.state.steps.length || current?.state.plan || current?.state.unknown))
        throw Error('task_busy');
      if (state.origin && state.origin !== this.origin(url)) throw Error('task_origin_changed');
      active = { ...grant, taskId, state };
      this.live.set(this.key(grant), active);
    }
    if (p.outcome !== undefined) {
      if (!['applied', 'not_applied'].includes(p.outcome) || (!state.plan?.pending && !state.unknown))
        throw Error('task_no_pending_write');
      if (state.unknown) {
        if (p.outcome === 'applied') state.gap = state.unknown;
        delete state.unknown;
      } else {
        delete state.plan!.pending;
        delete state.plan!.error;
        if (p.outcome === 'applied') this.advance(state);
      }
    }
    if (p.op === 'discard') {
      if (!state.plan || state.plan.pending) throw Error('task_cannot_discard');
      delete state.plan;
    }
    Object.assign(state, notes);
    if (notes.next && state.plan) state.plan.next = notes.next;
    if (Object.keys(notes).length || p.outcome || p.op === 'discard') this.store.save(taskId, state);
    const plan = state.plan;
    return { taskId, goal: state.goal, rules: state.rules, next: state.next, origin: state.origin,
      steps: state.steps.length, last: state.steps.slice(-2), inputs: Portable.keys(state.steps),
      ...(active ? { sessionId: active.sessionId, pageId: active.pageId, nextSeq: nextSeq(active.sessionId) } : { needsBinding: true }),
      ...(state.gap ? { notPortable: state.gap } : {}),
      ...(state.unknown ? { pendingWrite: true, current: state.unknown } : {}),
      ...(plan ? { completed: plan.index, remaining: plan.steps.length - plan.index,
        current: plan.steps[plan.index], needs: Portable.keys(plan.steps.slice(plan.index)),
        pendingWrite: !!plan.pending, errorAtStep: plan.error, afterBatch: plan.next } : {}) };
  }

  preset(p: Params): Params {
    const { state } = this.lookup(p.taskId);
    if (state.gap) throw Error('task_not_portable');
    if (!state.origin || !state.steps.length || state.plan || state.unknown) throw Error('task_incomplete');
    const { steps, origin } = state;
    if (p.op === 'get') return { taskId: p.taskId, origin, steps, inputs: Portable.keys(steps) };
    if (p.op === 'export') return { taskId: p.taskId, inputs: Portable.keys(steps), steps: steps.length,
      filename: 'task-' + p.taskId + '.mjs', mimeType: 'text/javascript', text: PlaywrightExport.emit(steps, origin) };
    if (p.op !== 'run') throw Error('invalid_params');
    return { origin, steps, inputs: p.inputs, sessionId: p.sessionId, pageId: p.pageId, seq: p.seq };
  }

  /** Record the actual resolved element, before the browser receives the write. */
  begin(p: Params, method: string, url: string, target?: Params): void {
    const t = this.live.get(this.key(p));
    if (!t) return;
    const s = t.state;
    this.check(s);
    const origin = this.origin(url);
    s.origin ??= origin;
    let input = p.input;
    if (method === Method.Fill && !input) {
      const used = new Set(Portable.keys(s.steps));
      let i = 1;
      while (used.has('field' + i)) i++;
      input = 'field' + i;
    }
    const parsed = Portable.Step.safeParse({ op: method, ...target, input, ...(method === Method.Press ? {key:p.key} : {}) });
    if (parsed.success && origin && origin === s.origin && s.steps.length < 64) {
      s.plan = { steps: [parsed.data], index: 0, pending: true, next: p.next };
    } else s.unknown = method;
    this.save(t);
  }

  finish(p: Params, result: Params, original = result): Params {
    const t = this.live.get(this.key(p));
    if (!t) return original;
    const s = t.state;
    const step = s.plan?.steps[0];
    if (result.sideEffect === 'applied' && !result.error) {
      if (s.unknown) { s.gap = s.unknown; delete s.unknown; }
      else if (s.plan?.pending) this.advance(s);
    } else if (result.sideEffect === 'none') {
      delete s.plan;
      delete s.unknown;
    }
    this.save(t);
    return { ...original, taskId: t.taskId, nextSeq: p.seq + 1,
      ...(step?.input ? { input: step.input } : {}), ...(s.gap ? { notPortable: s.gap } : {}),
      ...(s.unknown || s.plan?.pending ? { pendingWrite: true } : {}) };
  }

  condition(p: Params, result: Params, url?: string): Params {
    const t = this.live.get(this.key(p));
    if (!t || !result.passed || t.state.plan || t.state.unknown || this.busy.has(t.taskId)) return result;
    t.state.origin ??= this.origin(url);
    const target = p.condition === 'text' ? { text: p.value, contains: true }
      : ['visible', 'hidden'].includes(p.condition) ? { selector: p.value, hidden: p.condition === 'hidden' } : {};
    const step = Portable.Step.safeParse({ op: 'wait', ...target });
    if (step.success && t.state.steps.length < 64 && (!url || this.origin(url) === t.state.origin)) t.state.steps.push(step.data);
    else t.state.gap = p.condition;
    this.save(t);
    return { ...result, taskId: t.taskId, ...(t.state.gap ? { notPortable: t.state.gap } : {}) };
  }

  private check(state: TaskState): void {
    if (state.plan?.pending || state.unknown) throw Error('task_verify_pending_write');
    if (state.plan) throw Error('task_batch_incomplete');
  }

  private advance(state: TaskState): void {
    const plan = state.plan!;
    state.steps.push(plan.steps[plan.index]);
    delete plan.pending;
    if (++plan.index === plan.steps.length) {
      if (plan.next) state.next = plan.next;
      delete state.plan;
    }
  }

  async execute(p: Params, origin: string, run: Runner): Promise<Params> {
    const { clientId, sessionId, pageId } = p;
    const grant = { clientId, sessionId, pageId };
    let t = this.live.get(this.key(p)) ?? this.create(grant, origin);
    if (this.busy.has(t.taskId)) throw Error('task_busy');
    if (t.state.origin && t.state.origin !== origin) throw Error('task_origin_changed');
    if (t.state.plan?.pending || t.state.unknown) throw Error('task_verify_pending_write');
    if (!p.continue) this.check(t.state);
    // Replaying a preset must not append the same steps to its source or an earlier run.
    const replay = p.origin && !p.continue && (t.state.steps.length || t.state.gap);
    const plan: TaskState['plan'] = p.continue ? t.state.plan : { steps: p.steps as PortableStep[], index: 0, next: p.next };
    if (!plan) throw Error('task_nothing_to_continue');
    const remaining = plan.steps.slice(plan.index);
    if (!replay && t.state.steps.length + remaining.length > 64) throw Error('task_step_limit');
    const missing = Portable.keys(remaining).filter(k => !Object.hasOwn(p.inputs ?? {}, k));
    if (missing.length) return { taskId: t.taskId, nextSeq: p.seq + 1, error: 'missing_inputs', missing };
    if (replay) t = this.create(grant, origin, SessionTasks.notes(t.state));
    const info = { taskId: t.taskId, nextSeq: p.seq + 1 };
    const s = t.state;
    s.origin = origin;
    s.plan = plan;
    this.busy.add(t.taskId);
    try {
      const data: Record<string, string> = Object.create(null);
      const truncated: string[] = [];
      const start = Date.now();
      let chars = 0;
      delete plan.error;
      for (const step of remaining) {
        if (Date.now() - start > 15000 || (step.op === 'read' && chars + Portable.ReadLimit > 1200))
          return { ...info, more: true, completed: plan.index, data, truncated };
        const write = Portable.action(step) !== Action.Observe;
        if (write) plan.pending = true;
        if (write || step === remaining[0]) this.save(t);
        let result: Params;
        try { result = await run(step, step.input ? p.inputs[step.input] : undefined); }
        catch (e) {
          const code = (e as Error).message;
          const refused = ['task_origin_changed','page_forbidden','policy_denied','policy_invalid','not_authorized'].includes(code);
          result = { error: /^[a-z_]{1,60}$/.test(code) ? code : 'request_failed',
            sideEffect: write && !refused ? 'possible' : 'none' };
        }
        if (result.error || (write && result.sideEffect !== 'applied')) {
          plan.pending = write && result.sideEffect !== 'none';
          plan.error = result.error ?? 'outcome_unknown';
          this.save(t);
          return { ...info, error: plan.error, failedStep: plan.index + 1, completed: plan.index,
            pendingWrite: plan.pending, data, truncated };
        }
        if (step.as) {
          data[step.as] = result.text;
          chars += result.text.length;
          if (result.truncated) truncated.push(step.as);
        }
        this.advance(s);
        this.save(t);
      }
      return { ...info, steps: s.steps.length, data, ...(truncated.length ? { truncated } : {}), next: s.next };
    } finally { this.busy.delete(t.taskId); }
  }
}
