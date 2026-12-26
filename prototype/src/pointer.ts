import type { Params } from './protocol.js';

// Only the pointer check shipped by the pinned playwright-core 1.64.
// Other utility calls (including a different Playwright version) pass through.
const check = `async ([injected, node, { elementStates: elementStates2, frameVisible: frameVisible2 }]) => {
  return await injected.checkElementStates(node, elementStates2, frameVisible2);
}`.replace(/\s+/g, ' ');

// Runs in the isolated utility world. Keep Playwright's own rectangle
// comparisons and all other actionability checks. A slow frame can be
// replaced by a layout sample only on static targets. Never alter shared
// Playwright objects, page timers, focus or visibility.
export const pointerStates = async ([injected, node, { elementStates, frameVisible }]: any) => {
  const original = injected.utils.builtins;
  const moving = () => {
    for (let el = node; el; el = el.parentElement ?? el.getRootNode().host) {
      if (el.getAnimations().some((a: Animation) => a.pending || a.playState === 'running')) return true;
    }
    return false;
  };
  const local = Object.create(injected);
  const sample = (callback: FrameRequestCallback) => {
    const frame = original.requestAnimationFrame((time: number) => {
      clearTimeout(timer);
      callback(time);
    });
    const timer = setTimeout(() => {
      if (moving()) return;
      cancelAnimationFrame(frame);
      callback(performance.now());
    }, 64);
    return frame;
  };
  local.utils = { ...injected.utils, builtins: { ...original, requestAnimationFrame: sample } };
  return await local.checkElementStates(node, elementStates, frameVisible);
};

export function pointerCheck(method: string, params: Params): Params | undefined {
  if (method !== 'Runtime.callFunctionOn' || params?.functionDeclaration !== '(utilityScript, ...args) => utilityScript.evaluate(...args)') return;
  const args = params.arguments;
  const fn = args?.[3]?.value;
  if (typeof fn !== 'string' || fn.length > 500 || fn.replace(/\s+/g, ' ') !== check) return;
  const adjusted = args.slice();
  adjusted[3] = { value: pointerStates.toString() };
  return { ...params, arguments: adjusted };
}
