// Copy this file from the installed Tether extension into your development extension.
(() => {
  const tetherId = 'YOUR_TETHER_ID';
  const probe = 'tether.reload.probe.v1';
  const request = 'tether.reload.request.v1';
  const instance = crypto.randomUUID();
  let requested = false;

  chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
    if (sender.id !== tetherId) return;
    if (message?.type === probe) {
      reply({ type: probe, instance, version: chrome.runtime.getManifest().version });
    } else if (message?.type === request && message.instance === instance && !requested) {
      requested = true;
      reply({ accepted: instance });
      setTimeout(() => chrome.runtime.reload(), 50);
    }
  });
})();
