# Change Log

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

> 说明：本文件由 Legacy V0 工具链生成，条目截至 2018-05-26（0.5.0 及以前）。Legacy 0.5.1（键空间/SW 隔离等修复）、0.5.2（恢复 localStorage 中的历史 `itCount`/`passOutLen` 配置）与 Modern V1 1.0.0（协议 `onepass-modern-v1` 正式冻结）的发行事实、验证矩阵与已知限制见 [`docs/RELEASE.md`](docs/RELEASE.md)、[`docs/PROTOCOL.md`](docs/PROTOCOL.md) 与 [`docs/MIGRATION_v0_to_v1.md`](docs/MIGRATION_v0_to_v1.md)。

<a name="0.5.0"></a>
# [0.5.0](https://github.com/e-cloud/1pass/compare/v0.4.0...v0.5.0) (2018-05-26)


### Bug Fixes

* avoid circular dependencies ([10c232a](https://github.com/e-cloud/1pass/commit/10c232a))


### Features

* upgrade install page with bootstrap 4 ([334f043](https://github.com/e-cloud/1pass/commit/334f043))
* **pwa:** initial version of pwa ([bf88a69](https://github.com/e-cloud/1pass/commit/bf88a69))
* **pwa:** support reading config from query and cache ([6966ef3](https://github.com/e-cloud/1pass/commit/6966ef3))



<a name="0.4.0"></a>
# [0.4.0](https://github.com/e-cloud/1pass/compare/v0.3.1...v0.4.0) (2017-05-20)


### Bug Fixes

* **install:** properly replace salt in offline src ([ce60552](https://github.com/e-cloud/1pass/commit/ce60552))
* **template:** add proper target for link tag ([71f4788](https://github.com/e-cloud/1pass/commit/71f4788))


### Features

* **bookmarklet:** only can move the panel when ctrl key is pressed ([beafa7b](https://github.com/e-cloud/1pass/commit/beafa7b))



<a name="0.3.1"></a>
## [0.3.1](https://github.com/e-cloud/1pass/compare/v0.3.0...v0.3.1) (2017-04-27)


### Bug Fixes

* ensure remove listen in case of mouse out of window ([61ef52c](https://github.com/e-cloud/1pass/commit/61ef52c))
* use client position instead of page position ([c9db36a](https://github.com/e-cloud/1pass/commit/c9db36a))



<a name="0.3.0"></a>
# [0.3.0](https://github.com/e-cloud/1pass/compare/v0.2.0...v0.3.0) (2017-04-27)


### Features

* add drag and move for bookmarklet panel ([202416c](https://github.com/e-cloud/1pass/commit/202416c))



<a name="0.2.0"></a>
# [0.2.0](https://github.com/e-cloud/1pass/compare/v0.1.2...v0.2.0) (2017-04-25)


### Bug Fixes

* demo test ([3973bef](https://github.com/e-cloud/1pass/commit/3973bef))
* handle special char like quotes ([d0b87ec](https://github.com/e-cloud/1pass/commit/d0b87ec))


### Features

* add mobile pages ([fb93bb2](https://github.com/e-cloud/1pass/commit/fb93bb2))
* auto save generated password to clipboard on click ([5b964af](https://github.com/e-cloud/1pass/commit/5b964af))
* update install for mobile pages ([f99fcef](https://github.com/e-cloud/1pass/commit/f99fcef))



<a name="0.1.2"></a>
## [0.1.2](https://github.com/e-cloud/1pass/compare/v0.1.1...v0.1.2) (2017-04-14)



<a name="0.1.1"></a>
## [0.1.1](https://github.com/e-cloud/1pass/compare/v0.1.0...v0.1.1) (2017-04-14)


### Bug Fixes

* problem links in install.html ([b514230](https://github.com/e-cloud/1pass/commit/b514230))



<a name="0.1.0"></a>
# 0.1.0 (2017-04-14)


### Bug Fixes

* drop doT rendering in onepass panel ([cd6f704](https://github.com/e-cloud/1pass/commit/cd6f704))
* improve onepass panel style and form constraints ([133a9e9](https://github.com/e-cloud/1pass/commit/133a9e9))
* inject the version into onepass panel template ([e7c22b1](https://github.com/e-cloud/1pass/commit/e7c22b1))


### Features

* add a BaseN module for BaseN algorithm ([a8bba93](https://github.com/e-cloud/1pass/commit/a8bba93))
* add a plain temlate and render flow ([ba53686](https://github.com/e-cloud/1pass/commit/ba53686))
* **BaseNBig:** add BigInteger and BaseNBig for long string encoding ([f92d386](https://github.com/e-cloud/1pass/commit/f92d386))
* finish install page ui and iteraction logic ([8429050](https://github.com/e-cloud/1pass/commit/8429050))
* implement the whole generation logic ([419a877](https://github.com/e-cloud/1pass/commit/419a877))
* set up the install page template ([369b4d0](https://github.com/e-cloud/1pass/commit/369b4d0))
* support auto-selecting the generated password ([79dd253](https://github.com/e-cloud/1pass/commit/79dd253))
