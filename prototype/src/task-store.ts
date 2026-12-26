import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { Portable } from './portable.js';

const note = z.string().trim().min(1).max(400);
const plan = z.object({
  steps: z.array(Portable.Step).min(1).max(64),
  index: z.number().int().nonnegative(), pending: z.boolean().optional(), error: z.string().optional(),
  next: note.optional(),
}).strict().refine(p => p.index < p.steps.length);
const state = z.object({
  version: z.literal(1), origin: z.string().url().max(1024).optional(), goal: note.optional(),
  rules: note.optional(), next: note.optional(), steps: z.array(Portable.Step).max(64),
  plan: plan.optional(), gap: z.string().optional(), unknown: z.string().optional(),
}).strict();
export type TaskState = z.infer<typeof state>;

/** Isolated by Broker client identity. Only named steps and task notes survive a connection. */
export class TaskStore {
  static readonly Note = note;
  static readonly Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);
  private memory = new Map<string, TaskState>();
  constructor(private root?: string) {}

  list(): string[] {
    if (!this.root) return [...this.memory.keys()].reverse();
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root).filter(n => /^task-[a-z0-9][a-z0-9_-]{0,47}\.json$/.test(n))
      .map(n => ({ id: n.slice(5, -5), time: statSync(join(this.root!, n)).mtimeMs }))
      .sort((a, b) => b.time - a.time).map(x => x.id);
  }

  private file(id: string): string {
    if (!TaskStore.Id.safeParse(id).success) throw Error('invalid_task_id');
    return join(this.root!, 'task-' + id + '.json');
  }

  load(id: string): TaskState {
    if (!this.root) {
      const item = this.memory.get(id);
      if (!item) throw Error('task_not_found');
      return structuredClone(item);
    }
    const file = this.file(id);
    if (!existsSync(file)) throw Error('task_not_found');
    try {
      const saved = state.parse(JSON.parse(readFileSync(file, 'utf8')));
      if (saved.origin && (!/^https?:\/\//.test(saved.origin) || new URL(saved.origin).origin !== saved.origin))
        throw Error();
      return saved;
    } catch { throw Error('task_invalid_checkpoint'); }
  }

  save(id: string, data: TaskState): void {
    if (!this.root) { this.memory.set(id, structuredClone(data)); return; }
    const file = this.file(id);
    this.write(file, JSON.stringify(data));
  }

  private write(file: string, content: string): void {
    const temp = file + '.' + randomUUID();
    try {
      mkdirSync(this.root!, { recursive: true, mode: 0o700 });
      writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    } catch {
      rmSync(temp, { force: true });
      throw Error('task_write_failed');
    }
  }
}
