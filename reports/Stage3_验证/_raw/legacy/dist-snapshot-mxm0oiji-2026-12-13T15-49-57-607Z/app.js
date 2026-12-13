/**
 * 根入口脚本：只做两件事。
 *
 *   1. 从 ./build-meta.json 读取构建元数据并渲染（v0 版本 / v1 构建号 / 构建时间）；
 *   2. 退役历史根路径 Service Worker：注销旧根 SW，并只清理它遗留的缓存。
 *
 * 明确不做：不注册新的 Service Worker、不读写任何版本配置（不碰 onepass.v1.store /
 * 旧版 localStorage）、不管理跨版本缓存、不加载 v0/v1 的业务脚本。
 * 退役过程完全异步，任何失败都不影响页面与版本入口。
 */
(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // 1. 构建元数据
  // ---------------------------------------------------------------------------
  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function formatBuiltAt(raw) {
    if (!raw) return "—";
    var date = new Date(raw);
    if (Number.isNaN(date.getTime())) return String(raw);
    return date.toLocaleString("zh-CN", { hour12: false });
  }

  function renderBuildMeta(meta) {
    if (!meta || typeof meta !== "object") return;
    var v0Version = meta.v0Version ? String(meta.v0Version) : "—";
    var v1BuildId = meta.v1BuildId ? String(meta.v1BuildId) : "—";
    var buildId = meta.buildId ? String(meta.buildId) : "—";
    setText("meta-v0-version", v0Version);
    setText("meta-v0-version-meta", v0Version);
    setText("meta-v1-build", v1BuildId);
    setText("meta-build", buildId);
    var builtAtEl = document.getElementById("meta-built-at");
    if (builtAtEl) {
      builtAtEl.textContent = formatBuiltAt(meta.builtAt);
      if (meta.builtAt) builtAtEl.setAttribute("datetime", String(meta.builtAt));
    }
  }

  fetch("./build-meta.json", { cache: "no-store" })
    .then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    })
    .then(renderBuildMeta)
    .catch(function () {
      // 读取失败时保持占位符：版本选择不依赖构建元数据。
    });

  // ---------------------------------------------------------------------------
  // 2. 历史根 Service Worker 退役
  //
  // 0.4/0.5 的旧版把 SW 注册在站点根目录（scope "/"、脚本 "/sw.js"），并留下
  // `1pass-*` 与 `image-cache` 缓存。当前入口不再注册根 SW，但旧注册与旧缓存
  // 必须能被退役，否则旧 SW 会继续拦截根路径请求。
  //
  // 安全边界：只处理“本页所在目录”的注册，只删旧根 SW 命名的缓存；
  // 绝不触碰 onepass-v0-* / onepass-v1-* / 其它应用的缓存或注册。
  // ---------------------------------------------------------------------------
  var LEGACY_CACHE_PREFIX = "1pass-";
  var LEGACY_CACHE_EXTRA = ["image-cache"];

  function isLegacyRootCache(name) {
    return (
      typeof name === "string" &&
      (name.indexOf(LEGACY_CACHE_PREFIX) === 0 || LEGACY_CACHE_EXTRA.indexOf(name) >= 0)
    );
  }

  /** 本页所在目录：根部署为 "/"，子目录部署（如 GitHub Pages 项目站点）为 "/1pass/"。 */
  function pageBasePath() {
    try {
      return new URL("./", location.href).pathname;
    } catch (error) {
      return "/";
    }
  }

  function registrationScript(registration) {
    var worker =
      registration.active || registration.waiting || registration.installing || null;
    return worker && worker.scriptURL ? worker.scriptURL : "";
  }

  /** 旧根 SW：scope 就是本页目录，且脚本是该目录下的 sw.js。 */
  function isLegacyRootRegistration(registration, basePath) {
    try {
      if (new URL(registration.scope).pathname !== basePath) return false;
      var scriptURL = registrationScript(registration);
      if (!scriptURL) return false;
      return new URL(scriptURL).pathname === basePath + "sw.js";
    } catch (error) {
      return false;
    }
  }

  function retireLegacyRegistrations(basePath) {
    if (!("serviceWorker" in navigator) || typeof navigator.serviceWorker.getRegistrations !== "function") {
      return Promise.resolve(0);
    }
    return navigator.serviceWorker
      .getRegistrations()
      .then(function (registrations) {
        var targets = registrations.filter(function (registration) {
          return isLegacyRootRegistration(registration, basePath);
        });
        return Promise.all(
          targets.map(function (registration) {
            return registration.unregister().catch(function () {
              return false;
            });
          }),
        ).then(function (results) {
          return results.filter(Boolean).length;
        });
      })
      .catch(function () {
        return 0;
      });
  }

  function deleteLegacyCaches() {
    if (!("caches" in window)) return Promise.resolve(0);
    return caches
      .keys()
      .then(function (names) {
        var targets = names.filter(isLegacyRootCache);
        return Promise.all(
          targets.map(function (name) {
            return caches.delete(name).catch(function () {
              return false;
            });
          }),
        ).then(function (results) {
          return results.filter(Boolean).length;
        });
      })
      .catch(function () {
        return 0;
      });
  }

  function retireLegacyRootServiceWorker() {
    var root = document.documentElement;
    var basePath = pageBasePath();
    // 注销与清缓存互不依赖，并行执行；任一失败都不抛出。
    Promise.all([retireLegacyRegistrations(basePath), deleteLegacyCaches()]).then(function (result) {
      // 仅用于排障与自动化验收，不参与任何业务逻辑。
      root.setAttribute("data-legacy-root-sw-unregistered", String(result[0]));
      root.setAttribute("data-legacy-root-cache-deleted", String(result[1]));
      root.setAttribute("data-legacy-root-sw", "retired");
    });
  }

  function schedule() {
    // 放在 load 之后，避免与首屏渲染争主线程；失败不影响页面。
    setTimeout(retireLegacyRootServiceWorker, 0);
  }

  if (document.readyState === "complete") {
    schedule();
  } else {
    window.addEventListener("load", schedule, { once: true });
  }
})();
