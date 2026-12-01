/**
 * Web Audio render regression test.
 *
 * Builds tests/web-render with Vite, runs it in Electron (Chromium, for OfflineAudioContext) and
 * compares each render's fingerprint with tests/golden/web-render.json.
 *
 *   npm run test:web-render              compare against the golden file
 *   npm run test:web-render -- --update  rewrite the golden file (only after an intended sound change)
 *
 * Fingerprints are exact sample hashes, so they are tied to the Chromium build that renders them;
 * the golden file records the Electron version and the test says so when it differs.
 */
const { mkdtemp, writeFile, readFile, rm, mkdir } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, dirname } = require('node:path');
const { spawn } = require('node:child_process');

const root = resolve(__dirname, '..');
const testRoot = resolve(root, 'tests', 'web-render');
const outDir = resolve(root, 'dist-test', 'web-render');
const goldenPath = resolve(root, 'tests', 'golden', 'web-render.json');
const update = process.argv.includes('--update');

function electronBin() {
  return process.platform === 'win32'
    ? resolve(root, 'node_modules', 'electron', 'dist', 'electron.exe')
    : resolve(root, 'node_modules', '.bin', 'electron');
}

async function buildTestPage() {
  const { build } = await import('vite');
  await build({
    configFile: false,
    root: testRoot,
    base: './',
    logLevel: 'warn',
    build: { outDir, emptyOutDir: true, minify: false },
  });
}

async function runInElectron() {
  const workDir = await mkdtemp(join(tmpdir(), 'otonashi-web-render-'));
  const mainPath = join(workDir, 'main.cjs');
  const resultPath = join(workDir, 'result.json');
  const appCode = `
const { app, BrowserWindow } = require('electron');
const { writeFile } = require('node:fs/promises');
const errors = [];
const done = (payload, code) => writeFile(${JSON.stringify(resultPath)}, JSON.stringify(payload)).finally(() => app.exit(code));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
  await win.loadFile(${JSON.stringify(join(outDir, 'index.html'))});
  const result = await win.webContents.executeJavaScript(\`
    (async () => {
      for (let i = 0; i < 100 && !window.__runWebRenderTests; i += 1) await new Promise(r => setTimeout(r, 50));
      if (!window.__runWebRenderTests) throw new Error('test entry did not load');
      return await window.__runWebRenderTests();
    })()
  \`);
  done({ result, errors, electron: process.versions.electron, chrome: process.versions.chrome }, 0);
}).catch(error => { errors.push(error?.stack || String(error)); done({ errors }, 1); });
`;
  try {
    await writeFile(mainPath, appCode, 'utf8');
    const child = spawn(electronBin(), [mainPath], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    await new Promise(resolveExit => {
      child.on('exit', resolveExit);
      child.on('error', resolveExit);
    });
    if (!existsSync(resultPath)) throw new Error(`Electron produced no result.\n${stderr}`);
    return JSON.parse(await readFile(resultPath, 'utf8'));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main() {
  if (!existsSync(electronBin())) throw new Error(`electron binary not found: ${electronBin()}`);
  await buildTestPage();
  const run = await runInElectron();
  if (!run.result) throw new Error(`render tests crashed:\n${(run.errors || []).join('\n')}`);

  let failures = 0;
  for (const check of run.result.checks) {
    console.log(`  ${check.ok ? 'ok  ' : 'FAIL'} ${check.name}${check.detail ? ` (${check.detail})` : ''}`);
    if (!check.ok) failures += 1;
  }
  for (const error of run.errors || []) {
    console.log(`  FAIL console error: ${error}`);
    failures += 1;
  }

  if (update) {
    await mkdir(dirname(goldenPath), { recursive: true });
    const golden = { electron: run.electron, chrome: run.chrome, sampleRate: run.result.sampleRate, fingerprints: run.result.fingerprints };
    await writeFile(goldenPath, `${JSON.stringify(golden, null, 2)}\n`, 'utf8');
    console.log(`\nwrote ${Object.keys(golden.fingerprints).length} fingerprints to tests/golden/web-render.json (Electron ${run.electron})`);
  } else {
    if (!existsSync(goldenPath)) throw new Error('tests/golden/web-render.json is missing; run with --update to create it');
    const golden = JSON.parse(await readFile(goldenPath, 'utf8'));
    if (golden.electron !== run.electron) {
      console.log(`  note golden was recorded with Electron ${golden.electron}, running ${run.electron}; hash mismatches may come from Chromium, not the code`);
    }
    const names = new Set([...Object.keys(golden.fingerprints), ...Object.keys(run.result.fingerprints)]);
    for (const name of [...names].sort()) {
      const expected = golden.fingerprints[name];
      const actual = run.result.fingerprints[name];
      const ok = Boolean(expected && actual && expected.hash === actual.hash && expected.length === actual.length);
      if (!ok) failures += 1;
      const detail = ok ? '' : ` expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name} matches golden${detail}`);
    }
  }

  if (failures > 0) {
    console.error(`\n${failures} web render check(s) failed`);
    process.exitCode = 1;
  } else {
    console.log('\nall web render checks passed');
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
