import { Portable, type PortableStep } from './portable.js';

export class PlaywrightExport {
  static emit(steps: PortableStep[], origin: string): string {
    const names = Portable.keys(steps);
    const actions = steps.map((step, index) => [
      '    step = ' + (index + 1) + ';',
      '    checkUrl(page.url());',
      '    ' + PlaywrightExport.line(step),
    ].join('\n')).join('\n');

    return `import { pathToFileURL } from 'node:url';

const origin = ${JSON.stringify(origin)};
const timeout = ${Portable.Timeout};
export const parameters = ${JSON.stringify(names)};

function checkUrl(value) {
  const url = new URL(value);
  if (url.username || url.password || url.origin !== origin) throw Error('Task origin changed');
}

export async function run(page, inputs = {}) {
  for (const name of parameters) {
    if (!inputs || !Object.hasOwn(inputs, name) || typeof inputs[name] !== 'string')
      throw Error('Task input is missing or invalid');
  }
  const results = Object.create(null);
  let step;
  try {
${actions}
    checkUrl(page.url());
  } catch {
    throw Error('Task failed at step ' + step);
  }
  return { ...results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let browser;
  try {
    const url = process.env.TETHER_URL;
    checkUrl(url);
    const inputs = Object.fromEntries(parameters.map(name => [name, process.env['TETHER_INPUT_' + name]]));
    const { chromium } = await import('playwright');
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(url, { timeout });
    console.log(JSON.stringify(await run(page, inputs)));
  } catch (error) {
    console.error(/^Task (failed at step \\d+|input is missing or invalid|origin changed)$/.test(error.message)
      ? error.message : 'Task execution failed');
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
}
`;
  }

  private static line(step: PortableStep): string {
    const q = JSON.stringify;
    const target = step.role ? `page.getByRole(${q(step.role)}, { name: ${q(step.name)}, exact: true })`
      : step.label ? `page.getByLabel(${q(step.label)}, { exact: true })`
      : step.contains ? `page.getByText(${q(step.text)}).first()`
      : step.text ? `page.getByText(${q(step.text)}, { exact: true })` : `page.locator(${q(step.selector)})`;
    switch (step.op) {
      case 'fill': return `await ${target}.fill(inputs[${q(step.input)}], { timeout });`;
      case 'press': return `await ${target}.press(${q(step.key)}, { timeout });`;
      case 'hover': return `await ${target}.hover({ timeout });`;
      case 'click': return `await ${target}.click({ timeout });`;
      case 'wait': return `await ${target}.waitFor({ state: '${step.hidden ? 'hidden' : 'visible'}', timeout });`;
      case 'read': return `results[${q(step.as)}] = await ${target}.innerText({ timeout });`;
    }
  }
}
