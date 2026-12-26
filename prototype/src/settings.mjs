import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * @typedef {object} Preferences
 * @property {string} [runtime]
 * @property {string} [clientConfig]
 * @property {string} [scriptsDir]
 * @property {'compact'|'full'} [mcpProfile]
 * @property {'en'|'zh-CN'} [language]
 * @property {'chrome'|'edge'} [browser]
 * @property {boolean} [brokerAutostart]
 * @property {boolean} [browserWake]
 * @property {number} [snapshotMaxChars]
 */

/** Shared by the installer and the compiled runtime. Credentials stay in the role files. */
export class Settings {
  static ENV = 'TETHER_CONFIG_FILE';
  static NAME = 'config.json';
  static DEFAULTS = { mcpProfile: 'full', snapshotMaxChars: 1600 };
  static PATHS = ['runtime', 'clientConfig', 'scriptsDir'];
  static CHOICES = { mcpProfile: ['full', 'compact'], language: ['en', 'zh-CN'], browser: ['chrome', 'edge'] };
  static FLAGS = ['brokerAutostart', 'browserWake'];

  static file(env = process.env, platform = process.platform, home = homedir()) {
    const custom = env[Settings.ENV];
    if (custom !== undefined) {
      if (!path.isAbsolute(custom)) throw Error('TETHER_CONFIG_FILE must be an absolute path');
      return path.normalize(custom);
    }
    if (platform === 'win32') {
      const root = env.APPDATA || path.join(home, 'AppData', 'Roaming');
      return path.join(root, 'Tether', Settings.NAME);
    }
    const root = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME : path.join(home, '.config');
    return path.join(root, 'tether', Settings.NAME);
  }

  /** @returns {Preferences} */
  static read(file = Settings.file(), required = process.env[Settings.ENV] !== undefined) {
    let text;
    try { text = readFileSync(file, 'utf8'); }
    catch (error) {
      if (!required && error.code === 'ENOENT') return {};
      throw Error('Cannot read Tether configuration at ' + file);
    }
    let config;
    try { config = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw Error('Invalid Tether configuration at ' + file); }
    Settings.validate(config, file);
    for (const key of Settings.PATHS) {
      if (Object.hasOwn(config, key)) config[key] = path.resolve(path.dirname(file), config[key]);
    }
    return config;
  }

  static validate(config, file) {
    const invalid = () => Error('Invalid Tether configuration at ' + file);
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw invalid();
    for (const [key, value] of Object.entries(config)) {
      if (Settings.PATHS.includes(key)) {
        if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw invalid();
      } else if (Object.hasOwn(Settings.CHOICES, key)) {
        if (!Settings.CHOICES[key].includes(value)) throw invalid();
      } else if (Settings.FLAGS.includes(key)) {
        if (typeof value !== 'boolean') throw invalid();
      } else if (key === 'snapshotMaxChars') {
        if (!Number.isInteger(value) || value < 1 || value > 30000) throw invalid();
      } else throw invalid();
    }
  }

  /** @param {Preferences} config */
  static client(config, env = process.env) {
    return env.BB_CLIENT_CONFIG || config.clientConfig ||
      (config.runtime && path.join(config.runtime, '.local', 'agent.json'));
  }
}
