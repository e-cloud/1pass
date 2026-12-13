/**
 * 根入口脚本：只做一件事 —— 从 ./build-meta.json 读取构建元数据并渲染。
 *
 * 历史根 Service Worker 的退役逻辑**内联在 index.html 中**（不放在本文件）：
 * 旧 0.5.x 根 SW 会用 cacheFirst 返回旧的 /app.js，若退役依赖本脚本，升级路径会死锁。
 *
 * 明确不做：不注册新的 Service Worker、不读写任何版本配置（不碰 onepass.v1.store /
 * 旧版 localStorage）、不管理跨版本缓存、不加载 v0/v1 的业务脚本。
 */
(function () {
  "use strict";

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
})();
