/**
 * V0 黄金向量入口：用维护前保存的 12 组向量校验维护后 V0 源码，
 * 用 rollup 打包成 CommonJS 后在 Node 中执行，输出 JSON。
 */
import { generate } from '../../src/mvo/generate'

const SALT_DUMMY = 'I am a dummy salt. Do not use me.'
const SALT_INSTALL = '9rjixtK35p091K2glFZWDgueRFqmSNfX'

const cases = [
  {
    id: 'V0-001',
    note: '默认参数（dummy salt）',
    domain: 'www.example.com',
    username: '',
    master: 'correct horse battery staple',
    len: 16,
    charset: 94,
    itCount: 100,
    salt: SALT_DUMMY
  },
  {
    id: 'V0-002',
    note: '安装页默认 salt',
    domain: 'example.com',
    username: '',
    master: 'correct horse battery staple',
    len: 16,
    charset: 94,
    itCount: 100,
    salt: SALT_INSTALL
  },
  {
    id: 'V0-003',
    note: '自定义 salt',
    domain: 'login.example.org',
    username: 'alice',
    master: 'another master secret',
    len: 24,
    charset: 94,
    itCount: 50,
    salt: 'unit-test-salt'
  },
  {
    id: 'V0-004',
    note: '长度 32',
    domain: 'example.net',
    username: '',
    master: 'length-test-master',
    len: 32,
    charset: 62,
    itCount: 100,
    salt: SALT_INSTALL
  },
  {
    id: 'V0-005',
    note: '长度 6',
    domain: 'example.net',
    username: '',
    master: 'length-test-master',
    len: 6,
    charset: 94,
    itCount: 100,
    salt: SALT_INSTALL
  },
  {
    id: 'V0-006',
    note: '字符集 64',
    domain: 'mail.example.com',
    username: 'bob',
    master: 'charset-master',
    len: 20,
    charset: 64,
    itCount: 100,
    salt: SALT_DUMMY
  },
  {
    id: 'V0-007',
    note: '字符集 62',
    domain: 'mail.example.com',
    username: 'bob',
    master: 'charset-master',
    len: 20,
    charset: 62,
    itCount: 100,
    salt: SALT_DUMMY
  },
  {
    id: 'V0-008',
    note: '字符集 10',
    domain: 'mail.example.com',
    username: 'bob',
    master: 'charset-master',
    len: 20,
    charset: 10,
    itCount: 100,
    salt: SALT_DUMMY
  },
  {
    id: 'V0-009',
    note: '迭代 1',
    domain: 'example.com',
    username: '',
    master: 'iteration-master',
    len: 16,
    charset: 94,
    itCount: 1,
    salt: SALT_INSTALL
  },
  {
    id: 'V0-010',
    note: '迭代 1000',
    domain: 'example.com',
    username: '',
    master: 'iteration-master',
    len: 16,
    charset: 94,
    itCount: 1000,
    salt: SALT_INSTALL
  },
  {
    id: 'V0-011',
    note: '多级域名 + 用户名',
    domain: 'sub.deep.example.co.uk',
    username: 'Carol',
    master: 'subdomain master',
    len: 18,
    charset: 94,
    itCount: 100,
    salt: 'salt with spaces and 中文'
  },
  {
    id: 'V0-012',
    note: 'Unicode 用户名与主密码（锁定 UTF-8/BaseN 行为）',
    domain: 'xn--mnchen-3ya.de',
    username: '张三',
    master: '密码-test-密码',
    len: 16,
    charset: 94,
    itCount: 100,
    salt: SALT_INSTALL
  }
]

const results = cases.map((c) => {
  const password = generate({
    domain$: c.domain,
    username$: c.username,
    password$: c.master,
    passOutLen$: c.len,
    charset$: c.charset,
    itCount$: c.itCount,
    salt$: c.salt
  })
  return {
    id: c.id,
    note: c.note,
    inputs: {
      domain: c.domain,
      username: c.username,
      master: c.master,
      passOutLen: c.len,
      charset: c.charset,
      itCount: c.itCount,
      salt: c.salt
    },
    password
  }
})

// eslint-disable-next-line no-console
console.log(JSON.stringify({ source: 'e-cloud/1pass@0.5.0 src (pre-maintenance)', cases: results }, null, 2))
