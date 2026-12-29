export class Wire {
  static Host = 'com.freebird.browser_bridge';
  static Version = '2.0';
  static MaxBytes = 512 * 1024;
  static SessionRequest = 'requestSession';
  static ApprovalStatus = 'approvalStatus';
  static ListTabs = 'listTabs';
  static CreateTab = 'createTab';
  static CloseTab = 'closeTab';
  static Release = 'release';
  static Fill = 'fill';
  static Click = 'click';
  static Navigate = 'navigate';
  static Capabilities = 'capabilities';
  static AvailableTabs = 'availableTabs';
  static ReloadExtension = 'reload_extension';
  static Attach = 'cdpAttach';
  static Cdp = 'cdp';
  static Detach = 'cdpDetach';
  static ClientLost = 'clientLost';
  static Heartbeat = 'heartbeat';
  static Event = 'cdpEvent';
  static Network = 'network';
  static Upload = 'upload';
  static DownloadStart = 'downloadStart';
  static DownloadRead = 'downloadRead';
  static DownloadDrop = 'downloadDrop';
  static Dialog = 'dialog';
  static PopupCandidates = 'popupCandidates';
  static AdoptPopup = 'adoptPopup';
  static Pending = 'pending';
  static Approved = 'approved';
  static Denied = 'denied';
  static Expired = 'expired';
}

export class SessionMode {
  static NewGroup = 'newGroup';
  static AttachExisting = 'attachExisting';
  static NameLimit = 80;
  static InvalidName = /[\u0000-\u001f\u007f]/;
}

export class SettingsMessage {
  static Page = 'options.html';
  static Request = 'settings.request';
  static Result = 'settings.result';
  static Read = 'read';
  static Save = 'save';
  static Timeout = 6000;
}

export class PopupMessage {
  static Status = 'popup.status';
  static Port = 'popup';
  static Pending = 'popup.pending';
  static Tabs = 'popup.tabs';
  static Approve = 'popup.approve';
  static Deny = 'popup.deny';
  static Sessions = 'popup.sessions';
  static Revoke = 'popup.revoke';
  static RevokeAll = 'popup.revokeAll';
  static Focus = 'popup.focus';
  static Error = 'popup.error';
  static AutoApproval = 'popup.autoApproval';
  static SetAutoApproval = 'popup.setAutoApproval';
  static BrokerStatus = 'popup.brokerStatus';
  static SetBrokerMode = 'popup.setBrokerMode';
  static Notify = 'popup.notify';
  static SetNotify = 'popup.setNotify';
  static NameGroups = 'popup.nameGroups';
  static SetNameGroups = 'popup.setNameGroups';
  static DirectAttach = 'popup.directAttach';
  static SetDirectAttach = 'popup.setDirectAttach';
}

export class Storage {
  static AutoApprove = 'autoApprove';
  static BrokerMode = 'brokerMode';
  static Notify = 'notify';
  static Reloaded = 'reloadedFor';
  static NameGroups = 'nameGroups';
  static DirectAttach = 'directAttach';
}

export class Broker {
  static Control = 'broker.control';
  static Status = 'broker.status';
  static Auto = 'auto';
  static On = 'on';
  static Off = 'off';
  static Probe = 'probe';
  static ModeAction = 'mode';
  static StateRunning = 'running';
  static StateStopped = 'stopped';
  static StateBackoff = 'backoff';
  static StateBlocked = 'blocked';
  static StateStarting = 'starting';
  static Alarm = 'broker-probe';
  static PortInUse = 'broker_port_in_use';
  static StartFailed = 'broker_start_failed';
  static Extension = 'extension';
  static Build = 'build';
}

export class NativeStatus {
  static Type = 'native.status';
  static Connected = 'connected';
  static Error = 'error';
  static Waiting = 'waiting';
  static Host = 'native_host_failed';
  static Config = 'host_config_failed';
  static Origin = 'host_origin_mismatch';
  static Hints = Object.freeze({
    [NativeStatus.Config]: 'nativeConfig', [NativeStatus.Origin]: 'nativeOrigin',
    broker_unavailable: 'nativeOffline', broker_tls_failed: 'nativeTLS',
    broker_auth_failed: 'nativeAuth', broker_disconnected: 'nativeClosed',
    native_frame_invalid: 'nativeFrame', [NativeStatus.Host]: 'nativeHost',
    broker_stopped: 'brokerStopped', broker_control_failed: 'brokerStartFailed',
    broker_port_in_use: 'brokerPortBusy', broker_start_failed: 'brokerStartFailed'
  });
  static SetupCodes = new Set([NativeStatus.Config, NativeStatus.Origin, NativeStatus.Host]);
}

export class GuideStep {
  static Install = 'install';
  static Register = 'register';
  static Broker = 'broker';
  static All = [GuideStep.Install, GuideStep.Register, GuideStep.Broker];
}

export class GuideMark {
  static Done = 'done';
  static Failed = 'failed';
  static Pending = 'pending';
  static Icon = Object.freeze({
    [GuideMark.Done]: '✓', [GuideMark.Failed]: '✗', [GuideMark.Pending]: '…'
  });
}

export class SetupGuide {
  static marks(code) {
    if (!NativeStatus.SetupCodes.has(code)) return null;
    return {
      [GuideStep.Install]: code === NativeStatus.Origin ? GuideMark.Done
        : code === NativeStatus.Config ? GuideMark.Failed : GuideMark.Pending,
      [GuideStep.Register]: code === NativeStatus.Config ? GuideMark.Pending : GuideMark.Failed,
      [GuideStep.Broker]: GuideMark.Pending
    };
  }
}

export class PolicySummary {
  static Field = 'policy';
  static Default = 'default';
  static Rules = 'rules';
  static Allow = 'allow';
  static Deny = 'deny';
}

export class Failure {
  static ExtensionUnavailable = 'extension_unavailable';
  static ExtensionUnconfirmed = 'extension_reload_unconfirmed';
  static ExtensionSelf = 'extension_self_reload';
  static Payload = 'payload_too_large';
  static ImageTimeout = 'image_timeout';
  static Invalid = 'invalid_request';
  static Forbidden = 'not_authorized';
  static Missing = 'resource_unavailable';
  static Busy = 'debugger_busy';
  static GroupFull = 'group_full';
  static Unsupported = 'unsupported_operation';
  static Failed = 'operation_failed';
  static NetworkUnavailable = 'network_unavailable';
  static NetworkPending = 'network_pending';
}

export class NetworkOp {
  static Start = 'start'; static List = 'list'; static Detail = 'detail';
  static Body = 'body'; static Stop = 'stop'; static Clear = 'clear'; static Http = 'http';
}

export class NetworkLimits {
  static Requests = 500; static Text = 8192; static Events = 20;
  static Metadata = 12000; static Message = 1000; static Url = 512;
  static BodyChunk = 30000; static BodyDefault = 16000;
}

export class NetworkCdp {
  static Enable = 'Network.enable'; static Body = 'Network.getResponseBody';
  static Request = 'Network.requestWillBeSent'; static Response = 'Network.responseReceived';
  static RequestExtra = 'Network.requestWillBeSentExtraInfo'; static ResponseExtra = 'Network.responseReceivedExtraInfo';
  static Finished = 'Network.loadingFinished'; static Failed = 'Network.loadingFailed';
  static Cache = 'Network.requestServedFromCache';
  static Socket = 'Network.webSocketCreated'; static SocketPrefix = 'Network.webSocket';
  static SSE = 'Network.eventSourceMessageReceived'; static SocketType = 'WebSocket';
}

export class CdpMethod {
  static Allowed = new Set([
    'Accessibility.getFullAXTree', 'Accessibility.getPartialAXTree',
    'DOM.describeNode', 'DOM.disable', 'DOM.enable', 'DOM.getBoxModel', 'DOM.getContentQuads',
    'DOM.getDocument', 'DOM.getFrameOwner', 'DOM.querySelector', 'DOM.querySelectorAll', 'DOM.resolveNode', 'DOM.scrollIntoViewIfNeeded',
    'Emulation.clearDeviceMetricsOverride', 'Emulation.setDeviceMetricsOverride', 'Emulation.setFocusEmulationEnabled',
    'Input.dispatchKeyEvent', 'Input.dispatchMouseEvent', 'Input.insertText',
    'Log.disable', 'Log.enable', 'Page.addScriptToEvaluateOnNewDocument', 'Page.captureScreenshot',
    'Page.bringToFront', 'Page.createIsolatedWorld', 'Page.disable', 'Page.enable', 'Page.getFrameTree',
    'Page.navigate', 'Page.reload', 'Page.setLifecycleEventsEnabled', 'Page.stopLoading', 'Page.handleJavaScriptDialog',
    'Network.enable', 'Network.setCacheDisabled',
    'Performance.disable', 'Performance.enable', 'Runtime.callFunctionOn', 'Runtime.disable',
    'Runtime.enable', 'Runtime.evaluate', 'Runtime.getProperties', 'Runtime.releaseObject',
    'Runtime.runIfWaitingForDebugger', 'Target.detachFromTarget', 'Target.setAutoAttach'
  ]);
  static Internal = new Set(['Browser.getVersion', 'Target.getTargetInfo']);
  static NoChildTargets = 'Target.setAutoAttach';
}

export class BrowserAction {
  static NewTab = 'about:blank';
  static BlankWait = 1000;
  static BlankPoll = 25;
  static Http = 'http:';
  static Https = 'https:';
  static BadgeColor = '#b45309';
  static BadgeSession = '•';
  static BadgeSessionColor = '#0e7490';
  static BadgeError = '×';
  static BadgeErrorColor = '#64748b';
  static NotificationBasic = 'basic';
  static NotificationIcon = 'icons/icon-128.png';
  static DebuggerVersion = '1.3';
}

export class Diagnostics {
  static Command = 'node bin/tether.mjs doctor';
  static Install = 'node bin/tether.mjs install';
  static Register = 'powershell -NoProfile -ExecutionPolicy Bypass -File prototype/scripts/register.ps1';
}

export class Limits {
  static ExtensionId = /^[a-p]{32}$/;
  static MaxBytes = 512 * 1024;
  static PendingMs = 120_000;
  static LeaseMs = 15_000;
  static GroupTabs = 10;
  static Dedupe = 64;
  static GroupPrefix = 'Tether-';
}
