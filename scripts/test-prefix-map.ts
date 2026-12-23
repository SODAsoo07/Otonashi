/**
 * Multi-pitch & prefix.map verification:
 * - Natural 2-pitch / 3-pitch suggestions clamped to C3..C5
 * - Descending B7..C1 prefix.map generation with exact semitone midpoint splits and parsePrefixMap round-trip
 * - Shift_JIS (ja) & UTF-8 (ko/en) oto.ini alias suffixing
 * - OpenUtau safety rule: NO character.txt / character.yaml / prefix.map / readme.txt / presamp.ini inside subfolders
 */
import {
  applySuffixToOtoBytes,
  buildMultiPitchRootMetaFiles,
  decodeOtoText,
  encodeShiftJis,
  formatPrefixMap,
  generateMultiPitchSuggestions,
  generatePrefixMapLines,
  normalizeMultiPitchEntries,
  packagePitchSubfolderFiles,
  parseOtoIni,
  parsePrefixMap,
  type VoicebankFile,
} from '../packages/engine-renderer/src/index.js';

let failures = 0;
function check(condition: unknown, message: string): void {
  if (condition) console.log(`  ok  ${message}`);
  else {
    failures += 1;
    console.error(`  FAIL ${message}`);
  }
}

console.log('1) Pitch normalization & suggestions');
const two = generateMultiPitchSuggestions(261.63, 2);
check(two.length === 2, `2-pitch suggestion returns 2 entries (got ${two.length})`);
check(two[0].label === 'C4' && two[1].label === 'F4', `C4 2-pitch suggests C4/F4 (got ${two.map(p => p.label).join('/')})`);

const three = generateMultiPitchSuggestions(261.63, 3);
check(three.length === 3, `3-pitch suggestion returns 3 entries (got ${three.length})`);
check(three.map(p => p.label).join('/') === 'G3/C4/F4', `C4 3-pitch suggests G3/C4/F4 (got ${three.map(p => p.label).join('/')})`);

const dedup = normalizeMultiPitchEntries([
  { label: 'F4', hz: 349.23 },
  { label: 'C4', hz: 261.63 },
  { label: 'C4', hz: 261.63 },
  { label: 'bad', hz: 10 },
]);
check(dedup.length === 2 && dedup[0].label === 'C4' && dedup[1].label === 'F4', 'sorts ascending, deduplicates, drops invalid Hz');

console.log('2) prefix.map generation & parsePrefixMap round-trip');
const lines = generatePrefixMapLines(three);
check(lines.length === 84, `C1..B7 produces 84 lines (got ${lines.length})`);
check(lines[0].startsWith('B7\t\t_F4'), `top note B7 maps to _F4 (got ${lines[0]})`);
check(lines[lines.length - 1].startsWith('C1\t\t_G3'), `bottom note C1 maps to _G3 (got ${lines[lines.length - 1]})`);

const parsed = parsePrefixMap(formatPrefixMap(three));
const byPitch = new Map(parsed.map(e => [e.pitch, e]));
check(parsed.length === 84, 'parsePrefixMap round-trips all 84 entries');
check(byPitch.get('G3')?.suffix === '_G3', 'G3 maps to _G3');
check(byPitch.get('C4')?.suffix === '_C4', 'C4 maps to _C4');
check(byPitch.get('F4')?.suffix === '_F4', 'F4 maps to _F4');
check(byPitch.get('A3')?.suffix === '_G3' && byPitch.get('A#3')?.suffix === '_C4', 'G3/C4 midpoint boundary splits cleanly (A3->_G3, A#3->_C4)');

console.log('3) oto.ini suffixing (Shift_JIS & UTF-8)');
const jaOto = encodeShiftJis('a.wav=あ,10,50,-200,20,10\r\nka.wav=か,10,60,-200,25,12\r\n');
const jaSuffixed = parseOtoIni(decodeOtoText(applySuffixToOtoBytes(jaOto, 'shift_jis', '_C4'), 'shift_jis'));
check(jaSuffixed.length === 2 && jaSuffixed[0].alias === 'あ_C4' && jaSuffixed[1].alias === 'か_C4', 'Shift_JIS aliases suffixed correctly');

const koOto = new TextEncoder().encode('ga.wav=가,10,60,-200,25,12\r\n');
const koSuffixed = parseOtoIni(decodeOtoText(applySuffixToOtoBytes(koOto, 'utf-8', '_G3'), 'utf-8'));
check(koSuffixed.length === 1 && koSuffixed[0].alias === '가_G3', 'UTF-8 aliases suffixed correctly');

console.log('4) Subfolder packaging & OpenUtau root-only metadata rule');
const sampleFiles: VoicebankFile[] = [
  { path: 'a.wav', bytes: new Uint8Array([1, 2, 3]) },
  { path: 'a_wav.frq', bytes: new Uint8Array([4, 5]) },
  { path: 'oto.ini', bytes: jaOto },
  { path: 'character.txt', bytes: encodeShiftJis('name=test\r\n') },
  { path: 'character.yaml', bytes: new TextEncoder().encode('name: test\n') },
  { path: 'readme.txt', bytes: new TextEncoder().encode('readme\n') },
  { path: 'presamp.ini', bytes: new TextEncoder().encode('[VOWEL]\n') },
];
const packed = packagePitchSubfolderFiles({ label: 'C4', hz: 261.63 }, sampleFiles, 'shift_jis');
const subPaths = packed.subfolderFiles.map(f => f.path);
check(subPaths.includes('C4/a.wav') && subPaths.includes('C4/a_wav.frq') && subPaths.includes('C4/oto.ini'), 'audio and oto placed under C4/');
check(!subPaths.some(p => /character\.txt|character\.yaml|prefix\.map|readme\.txt|presamp\.ini/i.test(p)), 'CRITICAL: no root-only metadata files inside pitch subfolder');
check(packed.rootMetaFiles.length === 4, `all 4 root meta files separated (got ${packed.rootMetaFiles.length})`);

const rootMeta = buildMultiPitchRootMetaFiles({
  name: 'otonashi-multi',
  formatLabel: 'Tandoku',
  encoding: 'shift_jis',
  phonemizer: 'OpenUtau.Plugin.Builtin.JapaneseCVVCPhonemizer',
  pitches: three,
  formantSummary: 'Formant: 3/5.',
  presampBytes: new TextEncoder().encode('[VOWEL]\n'),
});
const rootPaths = rootMeta.map(f => f.path);
check(
  rootPaths.includes('character.txt')
    && rootPaths.includes('character.yaml')
    && rootPaths.includes('prefix.map')
    && rootPaths.includes('readme.txt')
    && rootPaths.includes('presamp.ini'),
  'root meta bundle contains character.txt, character.yaml, prefix.map, readme.txt, presamp.ini',
);

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed.`);
  process.exit(1);
}
console.log('\nAll prefixMap checks passed.');
