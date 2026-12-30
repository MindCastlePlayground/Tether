import { Rollback } from '../prototype/scripts/rollback.mjs';

export class Cmd {
  static CONFIG = 'config';
  static INSTALL = 'install';
  static DOCTOR = 'doctor';
  static EXTENSION = 'extension';
  static HELP = 'help';
  static UPGRADE = 'upgrade';
  static UPDATE = 'update';
  static ROLLBACK = 'rollback';
  static POLICY = 'policy';
  static RECORDS = 'records';
}

export class Interactive {
  static CANCELLED = 130;
}

// Stable ids for every wizard question; tests answer by id instead of by prompt order.
export class Step {
  static ACTION = 'action';
  static AGENTS = 'agents';
  static SCOPE = 'scope';
  static PROJECT = 'project';
  static BROWSER = 'browser';
  static MODE = 'mode';
  static HOME = 'home';
  static RUNTIME = 'runtime';
  static EXTENSION_DIR = 'extensionDir';
  static PYTHON = 'python';
  static LANGUAGE = 'language';
  static REGISTER = 'register';
  static OPEN = 'open';
  static FORCE = 'force';
  static UPGRADE = 'upgrade';
  static CONFIRM = 'confirm';
}

export class Choice {
  static UPDATE = 'update';
  static ROLLBACK = 'rollback';
  // Entry menu
  static INSTALL = 'install';
  static UPGRADE = 'upgrade';
  static RUNTIME_ONLY = 'runtimeOnly';
  static RESUME = 'resume';
  static CONFIGURE = 'configure';
  static REPAIR = 'repair';
  static EXTENSION = 'extension';
  static DOCTOR = 'doctor';
  static EXIT = 'exit';
  // Mode
  static QUICK = 'quick';
  static CUSTOM = 'custom';
  // Final confirmation
  static GO = 'go';
  static PREVIEW = 'preview';
}

// Runtime state found at the install home before the wizard asks anything.
export class State {
  static NONE = 'none';
  static PARTIAL = 'partial';
  static CURRENT = 'current';
  static STALE = 'stale';
  static NEWER = 'newer';
  static FOREIGN = 'foreign';
}

// Install progress phases; each prints one heading before its (possibly noisy) tool output.
export class Phase {
  static COPY = 'copy';
  static DEPS = 'deps';
  static VENV = 'venv';
  static PIP = 'pip';
  static SETUP = 'setup';
  static LAUNCHERS = 'launchers';
  static STOP = 'stop';
  static KEEP = 'keep';
  static SYNC = 'sync';
  static REGISTER = 'register';
  static AGENTS = 'agents';
}

export class Lang {
  static EN = 'en';
  static ZH = 'zh-CN';
  static detect() { return Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? Lang.ZH : Lang.EN; }
}

export class Opt {
  static NO_OPEN = 'no-open';
  static AUTO = 'auto';
  static AGENT = '--agent';
}

// Value-taking install options.
export class Arg {
  static CONFIG = 'config';
  static AGENT = 'agent';
  static SCOPE = 'scope';
  static PROJECT = 'project';
  static HOME = 'home';
  static RUNTIME = 'runtime';
  static BROWSER = 'browser';
  static LANGUAGE = 'language';
  static PYTHON = 'python';
}

export class InstallOption {
  static FORCE = 'force';
  static UPGRADE = 'upgrade';
  static EXTENSION_DIR = 'extension-dir';
  static ONLINE = 'online';
  static OUTPUT = 'output';
  static NO_CERTIFICATE = 'no-certificate';
  static LOCAL_TRANSPORT = 'loopback';
}

export class ServiceKey {
  static ENV = 'TETHER_ROOT';
  static CONFIG = 'TETHER_CONFIG';
  static AGENT = '.local/agent.json';
  static LIFECYCLE = 'dist/lifecycle.js';
  static RUNNING = 'running';
  static OFF = 'off';
  static STARTING = 'starting';
  static STOPPED = 'stopped';
  // BrokerLifecycle re-reads this before every start; mode "off" stops MCP/host from spawning a Broker.
  static STATE = '.local/broker-state.json';
  static BROKER = 'broker';
  static ROLES = [ServiceKey.BROKER, 'host', 'mcp'];
  static MODES = ['auto', 'on', ServiceKey.OFF];
  // Lists this runtime's running Node processes, one role name per line.
  static SCAN = String.raw`$r=[regex]::Escape($env:TETHER_ROOT); Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object { if ($_.CommandLine -match ($r + '\\dist\\(broker|host|mcp)\.js')) { $Matches[1] } }`;
  // Stops this runtime's Node broker/host processes; prints one line per broker it stopped.
  static HALT = String.raw`$r=[regex]::Escape($env:TETHER_ROOT); Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match ($r + '\\dist\\(broker|host)\.js') } | ForEach-Object { $b = $_.CommandLine -match 'broker\.js'; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; if ($b) { 'broker' } }`;
  static RESUME = "const {pathToFileURL}=await import('node:url');const m=await import(pathToFileURL(process.env.TETHER_ROOT+'/dist/lifecycle.js').href);const s=await new m.BrokerLifecycle(process.env.TETHER_CONFIG).ensure();process.stdout.write(JSON.stringify(s));";
}

// Fields of the runtime install marker.
export class Mark {
  static VERSION = 'version';
  static READY = 'ready';
  static UPGRADE = 'upgrade';
  static PAUSED = 'paused';
  static RUNNING = 'running';
}

export class Hint {
  static UPGRADE = 'tether upgrade';
  static INSTALL = 'tether install';
}

export class Scope {
  static PROJECT = 'project';
  static USER = 'user';
  // Agent configuration goes to the user home unless --scope project is given.
  static DEFAULT = Scope.USER;
}

// opencode 1.2.27 validates `mcp.<name>` with a strict schema: any other key invalidates the whole file.
export class OpenCode {
  static VERSION = '1.2.27';
  static MCP_KEYS = ['type', 'command', 'environment', 'enabled', 'timeout'];
  static SKILL_KEYS = ['name', 'description'];
}

export class Probe {
  static PATH = 'PATH';
  static PATHEXT = 'PATHEXT';
  static CODEX_HOME = 'CODEX_HOME';
  static DSH_HOME = 'DSH_HOME';
  static CONFIG_HOME = 'XDG_CONFIG_HOME';
  static BIN = { codex: 'codex', claude: 'claude', opencode: 'opencode', gemini: 'gemini', dsh: 'dsh' };
  static HOME = { codex: '.codex', claude: '.claude', cursor: '.cursor', gemini: '.gemini', dsh: '.dsh', config: '.config', opencode: 'opencode' };
}

export class Install {
  static NAME = 'tether';
  static SKILL = 'tether-browser';
  static MARKER = '.tether-install.json';
  static KEY = '.local/extension-public.json';
  static MANIFEST = 'extension/manifest.json';
  static RELOAD_HELPER = 'extension/tether-reload.js';
  static RELOAD_ID = 'YOUR_TETHER_ID';
  static ANCHOR = '【选择此目录加载Tether扩展】.txt';
  static LOCATION = 'installation.json';
  static EXTENSION_LOCATION = 'extension-location.json';
  static VERSION = '3.10.0';
  static RETRIES = 5;
  static RETRY_MS = 2000;
  static SERVER = 'tether';
  static HOST = 'com.freebird.browser_bridge';
  static SOURCE = Rollback.SOURCE;
  static REQUIRED = ['dist/mcp.js', 'dist/broker.js', 'dist/host.js', 'dist/lifecycle.js', '.local/mcp.exe', '.local/host.exe', '.local/broker.exe', '.local/agent.json', '.local/broker.json', '.local/native-host.json', 'extension/manifest.json'];
  static VALUES = [Arg.AGENT, Arg.SCOPE, Arg.PROJECT, Arg.HOME, Arg.RUNTIME, Arg.BROWSER, Arg.LANGUAGE, Arg.PYTHON];
  static FLAGS = ['dry-run', 'open-browser', 'no-register', 'help', Opt.NO_OPEN, InstallOption.ONLINE];
  static EXTRA_FLAGS = [InstallOption.FORCE, InstallOption.UPGRADE];
  static COMMANDS = [Cmd.INSTALL, Cmd.DOCTOR, Cmd.RECORDS, Cmd.EXTENSION, Cmd.HELP, Cmd.UPGRADE, Cmd.UPDATE, Cmd.ROLLBACK, Cmd.POLICY, Cmd.CONFIG];
  static OPTION = { DRY: 'dry-run', OPEN: 'open-browser', NO_REGISTER: 'no-register', NO_OPEN: Opt.NO_OPEN };
  static BROWSERS = ['chrome', 'edge'];
  static LANGUAGES = [Lang.EN, Lang.ZH];
  static EXCLUDE = ['.local', '.venv', '__pycache__', 'node_modules', 'dist', '.rollback', '.rollback-next', '.rollback-prev', '.rollback-hold'];
}

export class Policy {
  static FILE = 'policy.json';
  static VERSION = 1;
  static WILD = '*';
  static SESSION = 'session';
  static ALLOW = 'allow';
  static DENY = 'deny';
  static ASK = 'ask';
  static COMMANDS = ['list', 'add', 'remove', 'default', 'reset', 'path'];
  static ACTION = { LIST: 'list', ADD: 'add', REMOVE: 'remove', DEFAULT: 'default', RESET: 'reset', PATH: 'path' };
  static KEY = { VERSION: 'version', DEFAULT: 'default', RULES: 'rules', ID: 'id', CLIENT: 'client', ORIGIN: 'origin', ACTIONS: 'actions', EFFECT: 'effect', FIRST: 'first' };
  static VALUES = ['effect', 'actions', 'origin', 'client', 'id'];
  static FLAGS = ['first'];
  static EFFECTS = [Policy.ALLOW, Policy.DENY, Policy.ASK];
  static DEFAULTS = [Policy.ALLOW, Policy.DENY];
  static ACTIONS = [Policy.SESSION, 'availableTabs', 'observe', 'fill', 'click', 'navigate', 'createTab', 'closeTab', 'execute', 'reload_extension'];
  static FALLBACK = { [Policy.KEY.VERSION]: Policy.VERSION, [Policy.KEY.DEFAULT]: Policy.ALLOW, [Policy.KEY.RULES]: [] };
}
