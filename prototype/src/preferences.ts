import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { Config } from './config.js';
import { Settings } from './settings.mjs';
import { Limit, RuntimeFile, type Params } from './protocol.js';

/** Local Native Messaging only. The browser cannot choose the file to read or write. */
export class Preferences {
  static readonly Request = 'settings.request';
  static readonly Result = 'settings.result';

  private static file(host: string): string {
    if (process.env[Settings.ENV] !== undefined) return Settings.file();
    const location = join(dirname(dirname(host)), RuntimeFile.Location);
    try {
      const path = Config.load(location).settingsFile;
      if (path !== undefined) {
        if (typeof path !== 'string' || !isAbsolute(path)) throw Error();
        return path;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('read');
    }
    return Settings.file();
  }

  private static read(file: string) {
    let raw: string | undefined;
    try { raw = readFileSync(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('read');
    }
    try {
      const values = raw === undefined ? {} : JSON.parse(raw.replace(/^\uFEFF/, ''));
      Settings.validate(values, file);
      if (Buffer.byteLength(JSON.stringify(values)) > Limit.Frame / 2) throw Error();
      return { file, exists: raw !== undefined, values, revision: Config.hash(JSON.stringify([file, raw])) };
    } catch { throw Error('invalid'); }
  }

  private static save(file: string, msg: Params) {
    const values = msg.values;
    try {
      Settings.validate(values, file);
      if (Buffer.byteLength(JSON.stringify(values)) > Limit.Frame / 2) throw Error();
    } catch { throw Error('invalid'); }
    const current = Preferences.read(file);
    if (current.revision !== msg.revision) throw Error('conflict');
    const target = current.exists ? realpathSync(file) : file;
    const temp = target + '.' + randomUUID();
    try {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(temp, JSON.stringify(values, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, target);
    } catch {
      rmSync(temp, { force: true });
      throw Error('write');
    }
    return Preferences.read(file);
  }

  static handle(host: string, msg: Params): Params {
    const id = typeof msg.id === 'string' && msg.id.length <= 80 ? msg.id : '';
    const reply = { type: Preferences.Result, id };
    let file: string | undefined;
    try {
      if (!id || !['read', 'save'].includes(msg.action)) throw Error('invalid');
      file = Preferences.file(host);
      const result = msg.action === 'read' ? Preferences.read(file) : Preferences.save(file, msg);
      return { ...reply, ...result };
    } catch (error) {
      const reason = (error as Error).message;
      return { ...reply, file, error: ['invalid', 'conflict', 'write'].includes(reason) ? reason : 'read' };
    }
  }
}
