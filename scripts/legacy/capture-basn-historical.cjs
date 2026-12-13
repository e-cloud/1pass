#!/usr/bin/env node
/**
 * 采集 v0 BaseN 历史行为基线（Node 10.24.1）
 *
 * 背景：0.5.x 的 BaseN 实现在 blockBitsCount > 32 时仍使用 32 位位运算
 * （getBitsN / addBitsN 里的 <<、>>、|），高位被静默截断；当块值变成负数时，
 * bitsToChars 取到 alphabet[负数] === undefined，再被 Array#join 当作空串丢弃。
 * 因此 alphabet 10（blockBitsCount=53）与 alphabet 62（blockBitsCount=59）
 * 的长字符串输出与上游 64 位实现的期望值不一致，这是 0.5.0/0.5.1 的真实历史行为。
 *
 * 本脚本不修改任何算法，只把「当前实现实际输出什么」固化成 JSON 证据，
 * 供 v0/test/BaseN.spec.js 锁定断言使用（避免手抄出错）。
 *
 * 用法（cwd=v0，Node 10）：
 *   npx -y node@10.24.1 ..\scripts\legacy\capture-basn-historical.cjs ..\reports\Stage3_验证\_raw\legacy\basn-historical-capture.json
 */

const fs = require('fs');
const path = require('path');

const V0_ROOT = path.resolve(__dirname, '../../v0');
// 使用 v0 自带的 babel-core/register，保证与 mocha --compilers js:babel-core/register 一致
require(path.join(V0_ROOT, 'node_modules/babel-core/register'));

const BaseN = require(path.join(V0_ROOT, 'src/lib/BaseN')).default;
const { alphabets } = require(path.join(V0_ROOT, 'src/lib/BaseNHelpers'));

// 与 v0/test/BaseN.spec.js 完全一致的测试向量
const VECTORS = {
  long: 'xcvjnadad+-*erev;2[]3;4',
  longLong: '1235wdsd*&%@34155516.]\'{}>>"|;:`~)(_9-!@#$%^&*($ksjriojgsd+8*-+9*/e89rt8+28234*s/-*t8445756gh'
};

// 测试文件里当前（上游 64 位实现）的期望值，用于证明「哪些用例与历史行为不符」
const UPSTREAM_EXPECTED = {
  'long/alphabet10': '82379086335735473347193963040414616146298538886975777061',
  'long/alphabet62': '1ho2ilIlBUHpvBno6w0B4FmMZW82iP0A',
  'longLong/alphabet10': '683876117080674277154829739098988295701116562305016905872878532146254908220489474480530888048208429827838645659300068173397712636842574326961054911445470165162840648759502221470667679548110168619955750837194656983709311144811',
  'longLong/alphabet62': 'lZycEsFXLIiJX0q7tlhF6iVQBRmO1MhplObl0XINwi0yNFVv2d6x4uvcmyCZqgfZDyZZYZnewGZhP8zMZnwEDjAPVJyB1jSSXo6Gg1QFNqV9mXnuW43sGmBP0cnExhA'
};

const ALPHABET_KEYS = ['10', '32', '62', '64', '85', '91'];

function alphabetFor(key) {
  if (key === '10') return '0123456789';
  return alphabets[key];
}

function firstDiff(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return i;
  }
  return -1;
}

const result = {
  generator: 'scripts/legacy/capture-basn-historical.cjs',
  nodeVersion: process.version,
  nodeExecPath: process.execPath,
  generatedAt: new Date().toISOString(),
  purpose: '锁定 v0 BaseN 在 32 位块溢出下的历史输出，供 mocha 断言使用',
  blockConfig: {},
  cases: [],
  vectorMeta: {}
};

Object.keys(VECTORS).forEach(function (vectorName) {
  const originStr = VECTORS[vectorName];
  result.vectorMeta[vectorName] = {
    originStr: originStr,
    utf8ByteLength: Buffer.from(originStr, 'utf8').length
  };

  ALPHABET_KEYS.forEach(function (key) {
    const alphabet = alphabetFor(key);
    const codec = new BaseN(alphabet, 64);
    const encoded = codec.encodeString(originStr);
    const encodedAgain = codec.encodeString(originStr);
    const decodedFromEncoded = codec.decodeToString(encoded);
    const decodeTwice = codec.decodeToString(encoded);
    const upstreamExpected = UPSTREAM_EXPECTED[vectorName + '/alphabet' + key] || null;
    const decodedFromUpstream = upstreamExpected ? codec.decodeToString(upstreamExpected) : null;

    const item = {
      vector: vectorName,
      alphabet: key,
      alphabetLen: alphabet.length,
      blockBitsCount: codec.blockBitsCount,
      blockCharsCount: codec.blockCharsCount,
      encode: encoded,
      encodeLength: encoded.length,
      encodeStable: encoded === encodedAgain,
      encodeHasUndefinedLiteral: encoded.indexOf('undefined') !== -1,
      decodeOfEncode: decodedFromEncoded,
      decodeOfEncodeLength: decodedFromEncoded.length,
      decodeStable: decodedFromEncoded === decodeTwice,
      decodeOfUpstream: decodedFromUpstream,
      decodeOfUpstreamLength: decodedFromUpstream === null ? null : decodedFromUpstream.length,
      upstreamKey: vectorName + '/alphabet' + key,
      upstreamExpected: upstreamExpected,
      matchesUpstream: upstreamExpected
        ? encoded === upstreamExpected
        : null,
      firstDiffIndex: upstreamExpected
        ? firstDiff(encoded, upstreamExpected)
        : -1
    };
    result.cases.push(item);

    if (!result.blockConfig[key]) {
      result.blockConfig[key] = {
        alphabetLen: alphabet.length,
        blockBitsCount: codec.blockBitsCount,
        blockCharsCount: codec.blockCharsCount,
        overflows32Bit: codec.blockBitsCount > 32
      };
    }
  });
});

const outPath = process.argv[2];
if (!outPath) {
  console.error('用法: node capture-basn-historical.cjs <输出 JSON 路径>');
  process.exit(2);
}
const resolved = path.resolve(process.cwd(), outPath);
fs.mkdirSync(path.dirname(resolved), { recursive: true });
fs.writeFileSync(resolved, JSON.stringify(result, null, 2) + '\n', 'utf8');

console.log('NODE ' + process.version);
console.log('OUTPUT ' + resolved);
console.log('BLOCK_CONFIG ' + JSON.stringify(result.blockConfig));
result.cases.forEach(function (c) {
  console.log([
    c.vector,
    'alphabet=' + c.alphabet,
    'bits=' + c.blockBitsCount,
    'chars=' + c.blockCharsCount,
    'encodeLen=' + c.encodeLength,
    'stable=' + c.encodeStable,
    'matchesUpstream=' + c.matchesUpstream,
    'firstDiff=' + c.firstDiffIndex
  ].join(' '));
});

// --emit：输出可直接粘贴进 v0/test/BaseN.spec.js 的 ASCII 转义字面量
if (process.argv[3] === '--emit') {
  function jsLiteral(str) {
    return JSON.stringify(str).replace(/[\u007f-\uffff]/g, function (ch) {
      return '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4);
    });
  }
  console.log('--- EMIT BEGIN ---');
  result.cases.forEach(function (c) {
    if (!c.upstreamExpected) return;
    console.log('// ' + c.vector + ' / alphabet ' + c.alphabet + '（blockBitsCount=' + c.blockBitsCount + '）');
    console.log('encode: ' + jsLiteral(c.encode));
    console.log('decodeOfEncode: ' + jsLiteral(c.decodeOfEncode));
  });
  console.log('--- EMIT END ---');
}
