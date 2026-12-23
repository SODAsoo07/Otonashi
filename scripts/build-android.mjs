import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const androidDir = path.join(rootDir, 'android');
const releaseDir = path.join(rootDir, 'release');

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version || '0.0.0';
const isWin = process.platform === 'win32';
const isRelease = process.argv.includes('--release');

function run(cmd, args, cwd = rootDir, extraEnv = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, ...extraEnv },
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function findAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    isWin ? 'C:\\Android\\Sdk' : null,
    isWin && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null,
    !isWin && process.env.HOME ? path.join(process.env.HOME, 'Android', 'Sdk') : null,
    !isWin && process.env.HOME ? path.join(process.env.HOME, 'Library', 'Android', 'sdk') : null,
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

const sdkDir = findAndroidSdk();
if (!sdkDir) {
  console.error('Android SDK not found. Set ANDROID_HOME or install Android SDK.');
  process.exit(1);
}

const localPropsPath = path.join(androidDir, 'local.properties');
if (!fs.existsSync(localPropsPath)) {
  const escaped = sdkDir.replace(/\\/g, '\\\\').replace(/:/g, '\\:');
  fs.writeFileSync(localPropsPath, `sdk.dir=${escaped}\n`, 'utf8');
}

console.log(`[android] Using Android SDK: ${sdkDir}`);
run('npm', ['run', 'build']);
run('npx', ['cap', 'sync', 'android']);

const gradleCmd = isWin ? 'gradlew.bat' : './gradlew';
const gradleTask = isRelease ? 'assembleRelease' : 'assembleDebug';
run(gradleCmd, [gradleTask], androidDir, {
  ANDROID_HOME: sdkDir,
  ANDROID_SDK_ROOT: sdkDir,
});

const hasSigningEnv = Boolean(
  process.env.OTONASHI_KEYSTORE_PATH &&
  process.env.OTONASHI_KEYSTORE_PASSWORD &&
  process.env.OTONASHI_KEY_ALIAS &&
  process.env.OTONASHI_KEY_PASSWORD,
);
if (isRelease && !hasSigningEnv) {
  console.warn('[android] Release signing env vars not set (OTONASHI_KEYSTORE_PATH, OTONASHI_KEYSTORE_PASSWORD, OTONASHI_KEY_ALIAS, OTONASHI_KEY_PASSWORD). Building unsigned APK.');
}

const apkSrc = isRelease
  ? path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', hasSigningEnv ? 'app-release.apk' : 'app-release-unsigned.apk')
  : path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');

if (!fs.existsSync(apkSrc)) {
  console.error(`[android] Expected APK not found at ${apkSrc}`);
  process.exit(1);
}

fs.mkdirSync(releaseDir, { recursive: true });
const outName = isRelease
  ? (hasSigningEnv ? `OTONASHI-${version}-android-release.apk` : `OTONASHI-${version}-android-unsigned.apk`)
  : `OTONASHI-${version}-android.apk`;
const apkDst = path.join(releaseDir, outName);
fs.copyFileSync(apkSrc, apkDst);

const sizeMb = (fs.statSync(apkDst).size / (1024 * 1024)).toFixed(2);
console.log(`\n[android] Built APK: ${apkDst} (${sizeMb} MB)`);
