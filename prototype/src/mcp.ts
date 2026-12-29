import { BusinessApi } from './business-api.js';
import { basename, dirname, resolve } from 'node:path';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Views } from './views.js';
import { Portable } from './portable.js';
import { TaskStore } from './task-store.js';
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BridgeClient, ClientError, loadConfig } from "./client.js";
import { Rpc, NetworkOp, SupportMethod } from "./client-constants.js";
import { Config } from "./config.js";
import { Settings } from "./settings.mjs";
import { Brand, Limit, Method, Wake } from "./protocol.js";
import { Autostart } from "./autostart.js";
import { I18n, McpHint, McpText } from "./i18n.js";
import { BrowserWake } from "./wake.js";

import { ExecuteSpec } from "./execute.js";

class McpTools {
  static readonly EMPTY = z.object({});
  static readonly RELOAD_EXTENSION = z.object({ extensionId: z.string().regex(Limit.ExtensionId) }).strict();
  static readonly NOTES = {
    goal: TaskStore.Note.optional(), rules: TaskStore.Note.optional(), next: TaskStore.Note.optional(),
  };
  static readonly SESSION = z.object({ ...McpTools.NOTES, mode: z.enum(["newGroup", "attachExisting"]), url: z.string().optional(), tabId: z.number().int().nonnegative().optional(), groupName: z.string().max(80).regex(/^[^\u0000-\u001f\u007f]+$/).trim().min(1).optional() });
  static readonly APPROVAL = z.object({ pendingId: z.string() });
  static readonly TABS = z.object({ sessionId: z.string() });
  static readonly RELEASE = z.object({ sessionId: z.string(), seq: z.number().int().positive() });
  static readonly CREATE = z.object({ sessionId: z.string(), seq: z.number().int().positive(), url: z.string().optional() });
  static readonly PAGE = z.object({ sessionId: z.string(), pageId: z.string(), seq: z.number().int().positive() });
  static readonly EXECUTE = McpTools.PAGE.extend({
    mode: z.enum([ExecuteSpec.Playwright, ExecuteSpec.JavaScript]).optional(),
    code: z.string().min(1).max(ExecuteSpec.Code).optional(),
    timeoutMs: z.number().int().min(1).max(ExecuteSpec.MaxTimeout).optional(),
    steps: z.array(Portable.Step).min(1).max(64).optional(), continue: z.literal(true).optional(),
    inputs: Portable.Inputs.optional(), next: TaskStore.Note.optional(),
  }).strict().refine(p => p.steps || p.continue ? Portable.Batch.safeParse(p).success :
    !!p.mode && !!p.code && p.inputs === undefined && p.next === undefined);
  static readonly HTML = z.object({ sessionId:z.string(), pageId:z.string(), offset:z.number().int().nonnegative().optional(), maxChars:z.number().int().min(1).max(30000).optional(), captureId:z.string().min(1).max(100).optional() }).strict();
  static readonly NETWORK = z.object({ sessionId: z.string(), pageId: z.string(), op: z.enum(NetworkOp.All), requestId: z.string().optional(), url: z.string().optional(), type: z.string().optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional(), maxChars: z.number().int().min(1).max(30000).optional() }).strict().refine(p => !([NetworkOp.Detail, NetworkOp.Body] as string[]).includes(p.op) || !!p.requestId, {message: 'requestIdRequired'});
  static readonly TARGET = (o: { selector?: string; ref?: string }) => (o.selector === undefined) !== (o.ref === undefined);
  static readonly MATCH = z.union([z.string().min(1).max(100),z.array(z.string().min(1).max(100)).min(1).max(8)]);
  static readonly OBSERVATION = z.object({ match: McpTools.MATCH.optional(), refs: z.boolean().optional(), compact: z.boolean().optional(), scope: z.string().optional(), scopeRef: z.string().regex(/^[a-z0-9]{1,64}$/).optional(), maxChars: z.number().int().positive().optional() }).strict().refine(o => !(o.scope !== undefined && o.scopeRef !== undefined), { message: "scopeOrScopeRef" });
  static readonly FILL = z.object({ input: Portable.Key.optional(), next: TaskStore.Note.optional(), sessionId: z.string(), pageId: z.string(), seq: z.number().int().positive(), selector: z.string().optional(), ref: z.string().regex(/^[a-z0-9]{1,64}$/).optional(), value: z.string(), observe: McpTools.OBSERVATION.or(z.literal(false)).optional() }).refine(McpTools.TARGET, { message: "selectorOrRef" });
  static readonly ELEMENT = McpTools.PAGE.extend({ timing: z.boolean().optional(), next: TaskStore.Note.optional(), selector: z.string().optional(),
    ref: z.string().regex(/^[a-z0-9]{1,64}$/).optional(), observe: McpTools.OBSERVATION.or(z.literal(false)).optional() });
  static readonly HOVER = McpTools.ELEMENT.refine(McpTools.TARGET, { message: "selectorOrRef" });
  static readonly CLICK = McpTools.ELEMENT.extend({
    observe: McpTools.OBSERVATION.or(z.literal(false)).or(z.literal('target')).optional(),
  }).refine(McpTools.TARGET, { message: "selectorOrRef" });
  static readonly PRESS = McpTools.ELEMENT.extend({key: Portable.PressKey}).strict().refine(McpTools.TARGET, {message:"selectorOrRef"});
  static readonly images = process.env.TETHER_MCP_IMAGES !== 'off';
  static readonly SNAPSHOT = z.object({ view: (McpTools.images ? z.enum(['text','layout','vision']) : z.enum(['text','layout'])).optional(), compact: z.boolean().optional(), refs: z.boolean().optional(),
    match: McpTools.MATCH.optional(), diff: z.boolean().optional(), sessionId: z.string(), pageId: z.string(), scope: z.string().optional(), scopeRef: z.string().regex(/^[a-z0-9]{1,64}$/).optional(), outline: z.boolean().optional(), depth: z.number().int().positive().optional(), maxChars: z.number().int().positive().optional() }).strict().refine(o => !(o.scope !== undefined && o.scopeRef !== undefined), { message: "scopeOrScopeRef" }).refine(o => !o.view || o.view === 'text' || Object.keys(o).every(k => ['sessionId','pageId','view'].includes(k) || (o.view === 'layout' && (k === 'match' || k === 'maxChars'))));
  static readonly LOCATE = z.object({ sessionId: z.string(), pageId: z.string(), text: z.string().optional(), role: z.string().optional(), name: z.string().optional(), terms: z.array(z.string().trim().min(1).max(100)).min(1).max(8).optional(), exact: z.boolean().optional(), details: z.boolean().optional(), quick: z.boolean().optional(), selector: z.string().optional(), ref: z.string().regex(/^[a-z0-9]{1,64}$/).optional(), scope: z.string().optional(), scopeRef: z.string().regex(/^[a-z0-9]{1,64}$/).optional() }).refine(o => !(o.scope !== undefined && o.scopeRef !== undefined), { message: "scopeOrScopeRef" });
  static readonly NAVIGATE = z.object({ sessionId: z.string(), pageId: z.string(), seq: z.number().int().positive(), url: z.string() });
  static readonly WAIT = z.object({sessionId:z.string(),pageId:z.string(),condition:z.enum(SupportMethod.Conditions),value:z.string().min(1).max(2000),timeoutMs:z.number().int().min(0).max(15000).optional()}).strict();
  static readonly RECORDS = z.object({op:z.enum(SupportMethod.RecordOps).optional()}).strict();
  static readonly TRACE = z.object({ ...McpTools.NOTES, taskId: TaskStore.Id.optional(),
    sessionId: z.string().optional(), pageId: z.string().optional(),
    outcome: z.enum(['applied','not_applied']).optional(), op:z.enum(SupportMethod.TraceOps).optional(), offset:z.number().int().nonnegative().optional(), limit:z.number().int().min(1).max(100).optional()}).strict();
  static readonly PRESET = z.object({
    op:z.enum(SupportMethod.PresetOps), taskId: TaskStore.Id.optional(),
    inputs: Portable.Inputs.optional(), inline: z.boolean().optional(), id:z.string().max(64).optional(), title:z.string().max(80).optional(),
    steps:z.array(z.object({
      kind:z.enum(SupportMethod.PresetKinds), url:z.string().max(2000).optional(), selector:z.string().max(2000).optional(),
      role:z.string().max(64).optional(), name:z.string().max(200).optional(), value:z.string().max(16000).optional(),
      condition:z.enum(SupportMethod.Conditions).optional(), expect:z.string().max(2000).optional(), timeoutMs:z.number().int().min(0).max(15000).optional(),
    }).strict()).max(40).optional(),
    sessionId:z.string().optional(), pageId:z.string().optional(), seq:z.number().int().positive().optional(),
  }).strict().refine(p => p.taskId ? !p.id && !p.steps && ['get', 'export', 'run'].includes(p.op)
    : p.inputs === undefined && p.inline === undefined);

  static readonly COMPACT = new Set<string>(['capabilities','requestSession','availableTabs','approvalStatus',
    'listTabs','closeTab','release','snapshot','locate','fill','click','press','hover','wait','assert','trace','execute','preset']);
}

async function main(): Promise<void> {
  const settings = Settings.read();
  const path = Settings.client(settings) ?? process.env.TETHER_DEFAULT_CLIENT_CONFIG;
  if (!path) throw new Error("missingConfigPath");
  const env = {
    ...process.env,
    BB_CLIENT_CONFIG: path,
    BB_BROWSER: process.env.BB_BROWSER ?? settings.browser,
    BB_BROKER_AUTOSTART: process.env.BB_BROKER_AUTOSTART ?? (settings.brokerAutostart === false ? '0' : '1'),
    BB_BROWSER_WAKE: process.env.BB_BROWSER_WAKE ?? (settings.browserWake === false ? '0' : '1'),
  };
  await Autostart.run({ env });
  const client = new BridgeClient(await loadConfig(path));
  const wake = new BrowserWake(client, env);
  const views = new Views(settings.snapshotMaxChars);
  client.onDisconnect = () => { views.clear(); wake.lost(); };
  const folder = Config.extension(path);
  const server = new Server({ name: Brand.Name, version: Brand.Version }, { capabilities: { tools: {} } });
  const language = I18n.select(process.env.BB_LANGUAGE ?? settings.language, Intl.DateTimeFormat().resolvedOptions().locale);
  const descriptions = McpText.TOOLS[language];
  const all = [
    ["requestSession", descriptions.requestSession, McpTools.SESSION],
    ["approvalStatus", descriptions.approvalStatus, McpTools.APPROVAL],
    ["listTabs", descriptions.listTabs, McpTools.TABS],
    ["createTab", descriptions.createTab, McpTools.CREATE],
    ["closeTab", descriptions.closeTab, McpTools.PAGE],
    ["release", descriptions.release, McpTools.RELEASE],
    [Method.Execute, descriptions.execute, McpTools.EXECUTE],
    [Method.Html, descriptions.html, McpTools.HTML],
    ["fill", descriptions.fill, McpTools.FILL],
    ["click", descriptions.click, McpTools.CLICK],
    [Method.Press, descriptions.press, McpTools.PRESS],
    [Method.Hover, descriptions.hover, McpTools.HOVER],
    ["navigate", descriptions.navigate, McpTools.NAVIGATE],
    ["capabilities", descriptions.capabilities, McpTools.EMPTY],
    ["availableTabs", descriptions.availableTabs, McpTools.EMPTY],
    [Method.ReloadExtension, descriptions.reload_extension, McpTools.RELOAD_EXTENSION],
    ["snapshot", McpTools.images ? descriptions.snapshot : McpText.LAYOUT_ONLY[language], McpTools.SNAPSHOT],
    ["locate", descriptions.locate, McpTools.LOCATE],
    [Method.Network, descriptions.network, McpTools.NETWORK],
    [SupportMethod.Diagnose, descriptions.diagnose, McpTools.EMPTY],
    [SupportMethod.Wait, descriptions.wait, McpTools.WAIT],
    [SupportMethod.Assert, descriptions.assert, McpTools.WAIT],
    [SupportMethod.Records, descriptions.records, McpTools.RECORDS],
    [SupportMethod.Trace, descriptions.trace, McpTools.TRACE],
    [SupportMethod.Preset, descriptions.preset, McpTools.PRESET],
    ...BusinessApi.Names.map(name => [name, BusinessApi.Descriptions[name][language==='zh-CN'?1:0], BusinessApi.Schemas[name]] as const),
  ] as const;
  const compact = (process.env.BB_MCP_PROFILE ?? settings.mcpProfile) === 'compact';
  const tools = compact ? all.filter(([name]) => McpTools.COMPACT.has(name)) : all;
  server.setRequestHandler((await import("@modelcontextprotocol/sdk/types.js")).ListToolsRequestSchema, async () => ({ tools: tools.map(([name,description,schema]) => ({name,description,inputSchema:z.toJSONSchema(schema) as any})) }));
  server.setRequestHandler((await import("@modelcontextprotocol/sdk/types.js")).CallToolRequestSchema, async request => {
    const { name, arguments: args = {} } = request.params;
    const item = tools.find(t => t[0] === name);
    if (!item) return {isError:true,content:[{type:'text',text:JSON.stringify({code:'unsupportedMethod'})}]};
    let parsed: Record<string, unknown>;
    const run = async () => {
      const offline = name === Method.Capabilities || name === SupportMethod.Diagnose || name === SupportMethod.Records || name === SupportMethod.Trace || (name === SupportMethod.Preset && parsed.op !== 'run');
      if (!offline) await wake.ready();
      return client.call(name as typeof Rpc.METHODS[number], parsed);
    };
    let result: Record<string, any>;
    try {
      const validation = item[2].safeParse(args);
      if (!validation.success) throw new ClientError('invalid_params');
      parsed = views.prepare(name, validation.data as Record<string, unknown>);
      try { result = await run(); }
      catch (e) {
        // Recover the Broker/browser link, then retry what is known to be safe.
        const code = (e as Error).message;
        if (!Wake.Unsent.has(code) && !Wake.Lost.has(code)) throw e;
        wake.lost();
        if (!Wake.Unsent.has(code) && !Wake.Reads.has(name)) throw e;
        result = await run();
      }
      if (name === Method.Capabilities && !McpTools.images && result.snapshotViews)
        result.snapshotViews = result.snapshotViews.filter((v: string) => v !== 'vision');
      if (compact && name === Method.Capabilities) {
        result = { browserConnected: result.browserConnected, version: result.version, snapshotViews: result.snapshotViews,
          available: tools.map(([tool]) => tool).filter(tool => result.available.includes(tool)), policy: result.policy };
      }
      if (name === SupportMethod.Preset && parsed.op === 'export' && parsed.taskId && !result.error) {
        if (typeof result.text !== 'string') throw Error('invalid_response');
        const folder = resolve(settings.scriptsDir ?? resolve(dirname(path), 'scripts'), basename(path));
        const file = resolve(folder, 'task-' + parsed.taskId + '.mjs');
        const temp = file + '.' + randomUUID();
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeFile(temp, result.text, { flag: 'wx', mode: 0o600 });
        await rename(temp, file);
        result.file = file;
        if (!parsed.inline) delete result.text;
      }
      result = views.finish(name, parsed, result);
    } catch (e) {
      const err = e as Error & { code?: string; rpcCode?: number };
      const hint = err.message === Wake.Missing ? McpHint.BROWSER[language].replace("$1", () => folder) : undefined;
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ code: err.code ?? err.message, rpcCode: err.rpcCode, hint }) }] };
    }
    if (name === Method.Snapshot && (parsed.view !== 'vision' || result.error)) delete result.image;
    if (name === Method.Snapshot && (parsed.view === 'layout' || parsed.view === 'vision') && !result.error) {
      if (result.view !== parsed.view || !Array.isArray(result.controls)) return { isError:true, content:[{type:'text',text:'{"code":"view_unavailable"}'}] };
      if (parsed.view === 'vision') {
        const { image, ...map } = result;
        if (!McpTools.images || image?.type !== 'image' || image.mimeType !== 'image/jpeg' || typeof image.data !== 'string')
          return { isError:true, content:[{type:'text',text:'{"code":"image_unavailable"}'}] };
        return { content: [{ type: 'text', text: JSON.stringify(map) }, image] };
      }
    }
    return { isError: !!result?.error || result?.passed === false, content: [{ type: "text", text: JSON.stringify(result) }] };
  });
  await server.connect(new StdioServerTransport());
  process.stdin.on('end', () => client.close());
}

main().catch(() => { process.stderr.write("browserBridgeMcpFailed\n"); process.exitCode = 1; });
