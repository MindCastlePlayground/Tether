import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Agents, Detect } from './agents.mjs';
import { Arg, Cmd, Hint, Install, InstallOption, Interactive, Lang, Mark, Opt, Phase, Policy, Scope, ServiceKey, State } from './constants.mjs';
import { Wizard } from './wizard.mjs';
import { Tui } from './ui.mjs';
import { Copy } from './text.mjs';
import { Conflict, Files } from './files.mjs';
import { Runtime } from './runtime.mjs';
import { Service } from './service.mjs';
import { Browser } from './browser.mjs';
import { PolicyFile } from './policy.mjs';
import { Update } from '../prototype/scripts/update.mjs';
import { Settings } from '../prototype/src/settings.mjs';

export class Cli {
  static ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  static parse(args) {
    const command = args[0]?.startsWith('--') ? Cmd.HELP : args.shift() || Cmd.HELP;
    if (!Install.COMMANDS.includes(command)) throw new Error(`Unknown command: ${command}`);
    const options = { project: process.cwd() };
    const policy = command === Cmd.POLICY;
    if ((policy || command === Cmd.CONFIG) && args[0] && !args[0].startsWith('--')) options.action = args.shift();
    if (options.action === Policy.ACTION.DEFAULT && args[0] && !args[0].startsWith('--')) options.value = args.shift();
    const values = policy ? [...Install.VALUES, ...Policy.VALUES] : command === Cmd.RECORDS ? [Arg.RUNTIME, Arg.HOME, InstallOption.OUTPUT] : [...Install.VALUES, InstallOption.EXTENSION_DIR];
    const flags = policy ? [...Install.FLAGS, ...Policy.FLAGS] : [...Install.FLAGS, ...Install.EXTRA_FLAGS];
    if (command === Cmd.INSTALL) flags.push(InstallOption.NO_CERTIFICATE);
    while (args.length) {
      const token = args.shift();
      if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`);
      const key = token.slice(2);
      if (flags.includes(key)) options[key] = true;
      else if ((key === Arg.CONFIG || values.includes(key)) && args[0] && !args[0].startsWith('--')) options[key] = args.shift();
      else throw new Error(`Unknown or missing option: --${key}`);
    }
    if (options.config) options.config = path.resolve(options.config);
    const file = options.config ?? Settings.file();
    if (command !== Cmd.CONFIG && command !== Cmd.HELP && !options.help) {
      const settings = Settings.read(file, !!options.config || process.env[Settings.ENV] !== undefined);
      options.inheritLanguage = !options.language && fs.existsSync(file);
      options.language ??= settings.language;
      options.browser ??= settings.browser;
      if (!options.home && !options.runtime) {
        options.runtime = settings.runtime;
        options.clientConfig = Settings.client(settings);
      } else if (settings.runtime || settings.clientConfig) options.pinClient = true;
    }
    options.language ??= Lang.detect();
    options.browser ??= 'chrome';
    if (options.scope !== undefined && ![Scope.PROJECT, Scope.USER].includes(options.scope)) throw new Error('Scope must be project or user');
    if (!Install.LANGUAGES.includes(options.language)) throw new Error('Language must be en or zh-CN');
    if (!Install.BROWSERS.includes(options.browser)) throw new Error('Browser must be chrome or edge');
    if (options[InstallOption.NO_CERTIFICATE] && (options.runtime || options[InstallOption.UPGRADE])) {
      throw new Error('--no-certificate requires a fresh install with a new --home.');
    }
    return { command: options.help ? Cmd.HELP : command, options };
  }
  static help(language) {
    console.log(language === 'zh-CN' ? 'tether --version  显示当前安装器的版本号。' : 'tether --version  Print this installer’s release version.');
    console.log(language === 'zh-CN'
      ? 'tether config path | init  查看或初始化用户级配置。可用 --config PATH 或 TETHER_CONFIG_FILE 指定文件。'
      : 'tether config path | init  Locate or initialize user settings. Override with --config PATH or TETHER_CONFIG_FILE.');
    console.log(language === 'zh-CN'
      ? 'tether install --no-certificate [--home PATH]：全新安装时仅在本机使用无证书连接。'
      : 'tether install --no-certificate [--home PATH]: use a certificate-free loopback connection on a fresh install.');
    console.log(language === 'zh-CN' ? 'tether update [--runtime PATH | --home PATH]：从官方 main 拉取并更新安装（需要 Git）。' : 'tether update [--runtime PATH | --home PATH]: fetch official main and update installation (requires Git).');
    console.log(language === 'zh-CN' ? 'tether rollback [--runtime PATH | --home PATH]：临时回到最近一次升级前保留的版本；再执行一次则回到被换下的版本。' : 'tether rollback [--runtime PATH | --home PATH]: temporarily return to the version saved before the latest upgrade; run it again to return to the replaced version.');
    if (language === 'zh-CN') {
      console.log(`Tether 安装器（Windows、Node 22+、Python 3.10+）\n\n  tether                 在终端中不带参数运行：打开交互式安装向导\n  tether install [--agent codex,claude,cursor,opencode,gemini,dsh|auto] [选项]\n  tether upgrade [--runtime PATH | --home PATH]\n  tether rollback [--runtime PATH | --home PATH]\n  tether doctor [--runtime PATH | --home PATH] [--online]\n  tether records [--runtime PATH | --home PATH] [--output PATH]\n  tether extension [--browser chrome|edge] [--open-browser]\n  tether policy list|add|remove|default|reset|path [选项]\n\n选项：\n  --agent LIST|auto      省略或 auto：检测本机已安装的 Agent 并全部配置\n  --scope user|project   默认用户级（所有项目生效）；project 只写入单个项目\n  --project PATH         --scope project 时的项目目录（默认当前目录）\n  --home PATH            持久安装目录（默认 LOCALAPPDATA/Tether）\n  --runtime PATH         复用已配置的 prototype 目录\n  --python PATH          创建独立环境的 Python 解释器\n  --language en|zh-CN    MCP 描述及初始化提示语言\n  --no-register          跳过 HKCU 原生主机注册\n  --open-browser         打开扩展管理页。install 默认会打开，除非 --no-open\n  --no-open              install 成功后不打开浏览器\n  --dry-run              只预览路径，不写入或启动进程\n  --extension-dir PATH   扩展目录（默认 runtime/extension）\n  --force                备份后覆盖冲突项，保留无关内容\n  --upgrade              install 时升级托管 runtime\n\n策略（<runtime>/.local/policy.json，Broker 热加载，无需重启）：\n  tether policy list [--runtime PATH | --home PATH]                查看当前策略，未配置时显示默认策略\n  tether policy add --effect allow|deny|ask --actions a,b|* [--origin URL] [--client ID] [--id ID] [--first]\n  tether policy remove --id ID                                     删除规则\n  tether policy default allow|deny                                 设置默认效果\n  tether policy reset                                              删除策略文件，恢复默认策略\n  tether policy path                                               打印策略文件路径\n\n已有冲突的 MCP/Skill 会保留并报告。\n扩展需要手动启用开发者模式并加载已解压的扩展程序。\n安装器不会启动 Broker。根包尚未发布到 npm 公共仓库。\nupgrade 替换运行目录源码并保留 .local 与 .venv，不修改 Agent 配置，也不重新生成凭据。\nrollback 把 runtime 临时换回最近一次升级或更新前保留的那一个版本，保留 .local 与 .venv。再执行一次则回到被换下的版本。\n升级旧版本可运行 install --upgrade 或 tether upgrade；--force 可强制重装。`);
      return;
    }
    console.log(`Tether installer (Windows, Node 22+, Python 3.10+)\n\n  tether                 With no arguments in a terminal: open the interactive wizard\n  tether install [--agent codex,claude,cursor,opencode,gemini,dsh|auto] [options]\n  tether upgrade [--runtime PATH | --home PATH]\n  tether rollback [--runtime PATH | --home PATH]\n  tether doctor [--runtime PATH | --home PATH] [--online]\n  tether records [--runtime PATH | --home PATH] [--output PATH]\n  tether extension [--browser chrome|edge] [--open-browser]\n  tether policy list|add|remove|default|reset|path [options]\n\nOptions:\n  --agent LIST|auto      Omit or auto: detect and configure every installed agent\n  --scope user|project   Default: user (all projects); project writes into one project\n  --project PATH         Project folder for --scope project (default: current directory)\n  --home PATH            Durable installation home (default: LOCALAPPDATA/Tether)\n  --runtime PATH         Reuse an already configured prototype directory\n  --python PATH          Python executable for a fresh isolated venv\n  --language en|zh-CN    MCP descriptions and setup messages\n  --no-register          Skip HKCU Native Messaging registration\n  --open-browser         Open the extension manager. Install does this unless --no-open\n  --no-open              Do not open the browser after install\n  --dry-run              Print paths/plan without writes or processes\n  --extension-dir PATH   Extension destination (default: runtime/extension)\n  --force                Back up and replace conflicts; keep unrelated files\n  --upgrade              Upgrade managed runtime during install\n\nPolicy (<runtime>/.local/policy.json, hot-reloaded by the Broker, no restart needed):\n  tether policy list [--runtime PATH | --home PATH]                Show the current policy; prints the default when unset\n  tether policy add --effect allow|deny|ask --actions a,b|* [--origin URL] [--client ID] [--id ID] [--first]\n  tether policy remove --id ID                                     Delete a rule\n  tether policy default allow|deny                                 Set the default effect\n  tether policy reset                                              Delete the policy file and restore defaults\n  tether policy path                                               Print the policy file path\n\nExisting conflicting MCP entries/skills are preserved and reported.\nBrowser extension loading needs Developer mode + Load unpacked.\nInstallation never starts Broker. npm registry publication is not yet available.\nupgrade replaces runtime source, keeps .local and .venv, and does not change agent config or regenerate credentials.\nrollback restores the one version saved before the latest upgrade or update. It keeps .local and .venv. Run it again to return to the replaced version.\nUse install --upgrade or tether upgrade for older runtimes; --force reinstalls them.`);
  }
  static resolve(options, find = Detect.find) {
    const raw = options.agent;
    if (raw && raw !== Opt.AUTO) return { names: [...new Set(raw.split(',').filter(Boolean))], detected: false };
    const names = find(process.env, os.homedir(), fs.existsSync);
    if (!names.length) throw new Error(options.language === 'zh-CN' ? `未检测到已安装的 Agent。请使用 ${Opt.AGENT} 指定。` : `No installed agents detected. Pass ${Opt.AGENT}.`);
    return { names, detected: true };
  }
  static upgrade(runtime, options) {
    const zh = options.language === 'zh-CN';
    if (!fs.existsSync(runtime)) throw new Error(`Runtime not found: ${runtime}. Run ${Hint.INSTALL} first.`);
    console.log(`${zh ? '升级运行目录' : 'Upgrade runtime'}: ${runtime}`);
    console.log(zh ? '保留 .local 与 .venv，替换源码后构建。不修改 Agent 配置。' : 'Keeps .local and .venv, replaces source, then builds. Agent config is unchanged.');
    if (options[Install.OPTION.DRY]) return 0;
    if (process.platform !== 'win32') throw new Error('Native host setup currently supports Windows only. --dry-run works on other platforms.');
    const result = Runtime.upgrade(runtime, path.join(Cli.ROOT, 'prototype'), options);
    console.log(zh ? '升级完成。' : 'Upgrade complete.');
    if (result?.rollback) console.log(zh ? `已保留回退版本 ${result.rollback}。出现无法使用时可运行 tether rollback，或双击 runtime 目录中的 rollback.cmd。` : `Saved rollback version ${result.rollback}. If this version cannot be used, run tether rollback or double-click rollback.cmd in the runtime directory.`);
    if (result?.running) console.log(result.state === ServiceKey.RUNNING
      ? (zh ? 'Broker 已用新版本重启。' : 'Broker restarted on the new version.')
      : (zh ? `Broker 已停止，重启未完成（${result.state ?? 'unknown'}）；扩展或 MCP 会按需重新拉起。` : `Broker stopped but did not restart (${result.state ?? 'unknown'}); the extension or MCP will start it on demand.`));
    console.log(zh
      ? '浏览器扩展会在没有活动会话时自动重新加载；若弹窗仍是旧版，请在扩展管理页对 Tether 点击一次“重新加载”。已打开的 Agent 会话需重启才会使用新版 MCP。'
      : 'The browser extension reloads itself once no session is active; if the popup still looks old, click Reload for Tether on the extensions page once. Restart open agent sessions to use the new MCP.');
    return 0;
  }
  static rollback(runtime, options) {
    const zh = options.language === 'zh-CN';
    const metaFile = path.join(runtime, '.rollback', 'meta.json');
    if (!fs.existsSync(metaFile)) throw new Error(zh ? `没有可回退的版本：${runtime}` : `No rollback version is saved for ${runtime}.`);
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    console.log(zh ? `回退版本 ${meta.version}：${runtime}` : `Rollback version ${meta.version}: ${runtime}`);
    console.log(zh ? '保留 .local 与 .venv。再执行一次则回到被换下的版本。' : 'Keeps .local and .venv. Run rollback again to return to the replaced version.');
    if (options[Install.OPTION.DRY]) return 0;
    const script = path.join(runtime, '.rollback', 'rollback.mjs');
    if (!fs.existsSync(script)) throw new Error(zh ? '回退脚本缺失。请重新升级以保存回退版本。' : 'Rollback script is missing. Upgrade again to save a rollback version.');
    const result = spawnSync(process.execPath, [script, options.language], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(zh ? '回退失败。' : 'Rollback failed.');
    return 0;
  }
  static scope(name, options) { return options.scope ?? Scope.DEFAULT; }
  static config(options) {
    const file = options.config ?? Settings.file();
    const action = options.action ?? 'path';
    if (action === 'init' && !options[Install.OPTION.DRY]) {
      const runtime = Cli.root(options);
      const config = { ...Settings.DEFAULTS };
      if (options.home || options.runtime || fs.existsSync(path.join(runtime, ServiceKey.AGENT))) config.runtime = runtime;
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    } else if (!['path', 'init'].includes(action)) throw new Error('Use tether config path or tether config init');
    console.log(file);
    return 0;
  }
  static root(options) { return options.runtime ? path.resolve(options.runtime) : path.join(path.resolve(options.home || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Tether')), 'runtime'); }
  static extension(runtime, options) {
    return Runtime.location(runtime, options);
  }
  static plans(options, runtime) {
    const names = [...new Set((options.agent || '').split(',').filter(Boolean))];
    if (!names.length) throw new Error('Select at least one --agent');
    const env = options.inheritLanguage ? {} : { BB_LANGUAGE: options.language };
    if (options.config || process.env[Settings.ENV]) env[Settings.ENV] = options.config ?? Settings.file();
    if (options.pinClient) env.BB_CLIENT_CONFIG = path.join(runtime, ServiceKey.AGENT);
    const entry = { command: path.join(runtime, '.local', 'mcp.exe'), args: [], env };
    const context = { project: path.resolve(options.project), userHome: os.homedir(), codexHome: process.env.CODEX_HOME, configHome: process.env.XDG_CONFIG_HOME, dshHome: process.env.DSH_HOME };
    return names.map(name => {
      const dest = Agents.paths(name, Cli.scope(name, options), context);
      const before = Files.read(dest.config);
      let text;
      try { text = Agents.edit(name, before, entry, Boolean(options[InstallOption.FORCE])); }
      catch (error) { throw error instanceof Conflict ? new Conflict(`${dest.config}: ${error.message}`) : error; }
      const location = { server: Install.SERVER, runtime, mcpCommand: entry.command, clientConfig: options.clientConfig ?? path.join(runtime, '.local', 'agent.json'), agent: name, configFile: dest.config, language: options.language };
      const skills = Files.skill(path.join(Cli.ROOT, 'skills', Install.SKILL), dest.skill, location, Boolean(options[InstallOption.FORCE] || options[InstallOption.UPGRADE]));
      return { name, ...dest, before, text, skills };
    });
  }
  static print(options, runtime, plans = []) {
    const zh = options.language === 'zh-CN';
    console.log(`${zh ? '运行目录' : 'Runtime'}: ${runtime}`);
    for (const plan of plans) console.log(`${plan.name}\n  MCP: ${plan.config}\n  Skill: ${plan.skill}`);
    if (plans.some(plan => plan.name === 'dsh') && options.scope === Scope.PROJECT) console.log('dsh --patch ' + JSON.stringify(path.join(path.resolve(options.project), '.dsh', 'cordis.patch.yml')));
    const browser = Browser.plan(options.browser, runtime, process.env, Cli.extension(runtime, options));
    console.log(`${zh ? '扩展目录' : 'Extension'}: ${browser.folder}\n${zh ? '浏览器入口' : 'Browser manager'}: ${browser.url}`);
    console.log(zh ? `打开开发者模式 → 加载已解压的扩展程序 → 选择扩展目录（目录中有 manifest.json 和“${Install.ANCHOR}”）。` : `Enable Developer mode → Load unpacked → select the extension folder containing manifest.json and “${Install.ANCHOR}”.`);
    console.log(zh ? '安装器本身不会启动 Broker；加载扩展后默认 auto 模式会管理 Broker。' : 'The installer itself never starts Broker; once loaded, the extension manages it in auto mode by default.');
    return browser;
  }
  static doctor(runtime, options) {
    const checks = Install.REQUIRED.map(name => ({ file: name, present: fs.existsSync(path.join(runtime, name)) }));
    let valid = false;
    try { Runtime.check(runtime); valid = fs.existsSync(path.join(Cli.extension(runtime, options), 'manifest.json')); } catch { /* Only report metadata, never credentials. */ }
    const report = { runtime, valid, checks, broker: 'not-probed-or-started', browser: Browser.plan(options.browser, runtime, process.env, Cli.extension(runtime, options)) };
    if (options[InstallOption.ONLINE]) return import('./diagnostics.mjs').then(({ Diagnostics }) => Diagnostics.online(runtime, options, report));
    console.log(JSON.stringify(report, null, 2));
    return valid ? 0 : 1;
  }
  static async records(runtime, options) {
    const file = options.clientConfig ?? path.join(runtime, ServiceKey.AGENT.replaceAll('/', path.sep));
    const { BridgeClient, loadConfig } = await import(pathToFileURL(path.join(runtime, 'dist', 'client.js')).href);
    const client = new BridgeClient(await loadConfig(file));
    try {
      const data = await client.call('records', { op: 'export' });
      const target = path.resolve(options[InstallOption.OUTPUT] || 'tether-diagnostics.json');
      fs.writeFileSync(target, data.text, { encoding: 'utf8', flag: 'w' });
      console.log(target);
    } finally { client.close(); }
    return 0;
  }
  static policy(runtime, options) {
    const zh = options.language === 'zh-CN';
    const action = options.action;
    if (!Policy.COMMANDS.includes(action)) throw new Error(`Unknown policy action: ${action ?? '(missing)'}. Use ${Policy.COMMANDS.join('|')}`);
    const file = PolicyFile.file(runtime);
    if (!fs.existsSync(path.dirname(file))) throw new Error(zh ? `运行目录未安装：${path.dirname(file)}。请先运行 ${Hint.INSTALL}。` : `Runtime is not installed: ${path.dirname(file)}. Run ${Hint.INSTALL} first.`);
    if (action === Policy.ACTION.PATH) { console.log(file); return 0; }
    if (action === Policy.ACTION.LIST) {
      const missing = !fs.existsSync(file);
      console.log(JSON.stringify(PolicyFile.load(file), null, 2));
      if (missing) console.log(zh ? '未配置策略，execute 需要显式授权。' : 'No policy configured. Execute requires an explicit allow rule.');
      return 0;
    }
    if (action === Policy.ACTION.RESET) {
      PolicyFile.reset(file);
      console.log(zh ? '已恢复默认策略，execute 需要显式授权。' : 'Restored default policy. Execute requires an explicit allow rule.');
      return 0;
    }
    const data = PolicyFile.load(file);
    if (action === Policy.ACTION.ADD) {
      const rule = PolicyFile.rule(options, PolicyFile.nextId(data));
      PolicyFile.save(file, PolicyFile.add(data, rule, Boolean(options[Policy.KEY.FIRST])));
      console.log(zh ? `已添加规则 ${rule[Policy.KEY.ID]}` : `Added rule ${rule[Policy.KEY.ID]}`);
      return 0;
    }
    if (action === Policy.ACTION.REMOVE) {
      if (!options[Policy.KEY.ID]) throw new Error(zh ? '缺少 --id。' : 'Missing --id.');
      PolicyFile.save(file, PolicyFile.remove(data, options[Policy.KEY.ID]));
      console.log(zh ? `已删除规则 ${options[Policy.KEY.ID]}` : `Removed rule ${options[Policy.KEY.ID]}`);
      return 0;
    }
    if (action !== Policy.ACTION.DEFAULT) throw new Error(`Unknown policy action: ${action}`);
    if (!Policy.DEFAULTS.includes(options.value)) throw new Error(zh ? `默认效果只能是 allow 或 deny，收到：${options.value ?? '(空)'}` : `Default effect must be allow or deny, got: ${options.value ?? '(missing)'}`);
    PolicyFile.save(file, { ...data, [Policy.KEY.DEFAULT]: options.value });
    console.log(zh ? `默认效果已设为 ${options.value}` : `Default effect set to ${options.value}`);
    return 0;
  }
  // What already lives at a runtime directory: nothing, an unfinished/current/older install, or unrelated files.
  static state(runtime) {
    if (!fs.existsSync(runtime)) return { state: State.NONE };
    const marker = path.join(runtime, Install.MARKER);
    if (!fs.existsSync(marker)) return { state: State.FOREIGN };
    let meta;
    try { meta = Files.json(marker); } catch { return { state: State.PARTIAL }; }
    const old = meta[Mark.VERSION];
    const order = Runtime.compare(old, Install.VERSION);
    if (order > 0) return { state: State.NEWER, old };
    if (order < 0) return { state: State.STALE, old };
    return { state: meta[Mark.READY] ? State.CURRENT : State.PARTIAL, old };
  }
  // Wizard preflight: the same validation install runs before it writes anything.
  static check(args) {
    const { options } = Cli.parse([...args]);
    const root = Cli.root(options);
    const report = { root, ...(options.runtime ? { state: State.CURRENT } : Cli.state(root)) };
    const t = Copy.of(options.language);
    if (report.state === State.FOREIGN) return { ...report, error: t.found.foreign(root) };
    if (report.state === State.NEWER) return { ...report, error: t.found.newer(report.old, Install.VERSION) };
    try {
      Cli.plans(options, root);
      if (options.runtime) Runtime.check(root);
    } catch (error) {
      if (error instanceof Conflict) return { ...report, conflict: error.message };
      return { ...report, error: error.message };
    }
    // Only an upgrade/repair stops processes, so only then is it worth asking Windows what is running.
    const replacing = [State.STALE, State.PARTIAL].includes(report.state) || options[InstallOption.UPGRADE] || options[InstallOption.FORCE];
    if (replacing) report.busy = Service.scan(root);
    return report;
  }
  static env() {
    const { options } = Cli.parse([Cmd.INSTALL]);
    const { language } = options;
    const root = Cli.root(options);
    const browsers = Install.BROWSERS.filter(name => Browser.plan(name, root).exe);
    const agents = Detect.find(process.env, os.homedir(), fs.existsSync);
    return { language, root, ...Cli.state(root), agents, browsers, cwd: process.cwd(), home: path.dirname(root), check: Cli.check };
  }
  static async main(args) {
    if (args.length === 1 && args[0] === '--version') {
      console.log(Install.VERSION);
      return 0;
    }
    if (!args.length && process.stdin.isTTY && process.stdout.isTTY) {
      const env = Cli.env();
      const prompted = await Wizard.run(new Tui({}, Copy.of(env.language)), env);
      if (!prompted) return Interactive.CANCELLED;
      args = prompted;
    }
    const { command, options } = Cli.parse([...args]);
    if (command === Cmd.HELP) { Cli.help(options.language); return 0; }
    if (command === Cmd.CONFIG) return Cli.config(options);
    const runtime = Cli.root(options);
    if (command === Cmd.UPDATE) return Update.apply(runtime, options.language, Boolean(options[Install.OPTION.DRY]));
    if (command === Cmd.ROLLBACK) return Cli.rollback(runtime, options);
    if (command === Cmd.POLICY) return Cli.policy(runtime, options);
    if (command === Cmd.DOCTOR) return Cli.doctor(runtime, options);
    if (command === Cmd.RECORDS) return Cli.records(runtime, options);
    if (command === Cmd.EXTENSION) {
      const extension = Cli.extension(runtime, options);
      if (!fs.existsSync(path.join(extension, 'manifest.json'))) throw new Error('Extension not installed. Run install first or provide --runtime.');
      const browser = Cli.print(options, runtime);
      if (options[Install.OPTION.OPEN] && !options[Install.OPTION.DRY]) await Browser.open(browser);
      return 0;
    }
    if (command === Cmd.UPGRADE) return Cli.upgrade(runtime, options);
    const resolved = Cli.resolve(options);
    if (resolved.detected) console.log(`${options.language === 'zh-CN' ? '检测到 Agent' : 'Detected agents'}: ${resolved.names.join(', ')}`);
    options.agent = resolved.names.join(',');
    // Validate all destination configs/skill conflicts before preparing runtime or writing any agent config.
    const plans = Cli.plans(options, runtime);
    const browser = Cli.print(options, runtime, plans);
    if (options[Install.OPTION.DRY]) return 0;
    if (process.platform !== 'win32') throw new Error('Native host setup currently supports Windows only. --dry-run works on other platforms.');
    Runtime.prepare(runtime, path.join(Cli.ROOT, 'prototype'), options);
    Runtime.sync(runtime, { ...options, settingsFile: options.config ?? process.env[Settings.ENV] });
    for (const plan of plans) {
      // Abort rather than overwrite a config edited during setup.
      if (Files.read(plan.config) !== plan.before) throw new Error(`Configuration changed during setup: ${plan.config}. Run install again.`);
      for (const skill of plan.skills) {
        if ((fs.existsSync(skill.file) ? Files.read(skill.file) : null) !== skill.before) throw new Error(`Skill changed during setup: ${skill.file}. Preserve those edits before reinstalling.`);
      }
    }
    Runtime.register(runtime, options);
    Runtime.step(options, Phase.AGENTS);
    for (const plan of plans) {
      const backup = Files.write(plan.config, plan.text);
      if (backup) console.log(`Backup: ${backup}`);
      for (const skill of plan.skills) Files.write(skill.file, skill.text);
    }
    if (!options[Install.OPTION.NO_OPEN]) {
      try { await Browser.open(browser); }
      catch (error) { console.log(error.message); }
    }
    console.log(options.language === 'zh-CN' ? '\n安装完成。' : '\nInstalled.');
    const t = Copy.of(options.language);
    console.log(`${t.next}:\n${t.nextSteps(browser.url, browser.folder).map((line, i) => `  ${i + 1}. ${line}`).join('\n')}`);
    return 0;
  }
}
