/**
 * 统一入口脚本：版本展示、缓存清点与显式清理。
 * 这里不加载 v0/v1 的任何业务代码，只做入口自身的工作。
 */
(function () {
  "use strict";

  var meta = {};
  try {
    meta = JSON.parse(document.getElementById("build-meta").textContent);
  } catch (error) {
    meta = { buildId: "?", v1BuildId: "?", v0Version: "?" };
  }

  var statusEl = document.getElementById("sw-state");
  var noteEl = document.getElementById("note");
  var tableEl = document.getElementById("caches");
  var tbody = tableEl.querySelector("tbody");

  function setNote(text) {
    noteEl.textContent = text;
  }

  function currentRootCache() {
    return "onepass-root-" + meta.buildId;
  }

  function classify(name) {
    if (name.indexOf("onepass-v1-") === 0) return "v1（请到 v1 设置页清理）";
    if (name.indexOf("onepass-root-") === 0) return "入口";
    if (name.indexOf("onepass-v0-") === 0 || name.indexOf("1pass-") === 0 || name === "image-cache") return "v0";
    return "其它";
  }

  function renderCaches(entries) {
    tbody.textContent = "";
    if (entries.length === 0) {
      tableEl.hidden = true;
      return;
    }
    tableEl.hidden = false;
    entries.forEach(function (entry) {
      var row = document.createElement("tr");
      var name = document.createElement("td");
      name.textContent = entry.name;
      var scope = document.createElement("td");
      scope.textContent = classify(entry.name);
      var count = document.createElement("td");
      count.textContent = String(entry.count);
      row.appendChild(name);
      row.appendChild(scope);
      row.appendChild(count);
      tbody.appendChild(row);
    });
  }

  function listCaches() {
    if (!("caches" in window)) {
      renderCaches([]);
      setNote("当前浏览器不支持 CacheStorage：该部分能力不可用（以实测为准）。");
      return Promise.resolve([]);
    }
    return caches
      .keys()
      .then(function (names) {
        return Promise.all(
          names.map(function (name) {
            return caches.open(name).then(function (cache) {
              return cache.keys().then(function (requests) {
                return { name: name, count: requests.length };
              });
            });
          }),
        );
      })
      .then(function (entries) {
        entries.sort(function (a, b) {
          return a.name.localeCompare(b.name);
        });
        renderCaches(entries);
        return entries;
      });
  }

  function refresh() {
    listCaches().catch(function (error) {
      setNote("读取缓存失败：" + error.message);
    });
  }

  function deleteNames(names) {
    if (names.length === 0) return Promise.resolve(0);
    return Promise.all(
      names.map(function (name) {
        return caches.delete(name).then(function (ok) {
          return ok ? 1 : 0;
        });
      }),
    ).then(function (results) {
      return results.reduce(function (sum, value) {
        return sum + value;
      }, 0);
    });
  }

  document.getElementById("refresh").addEventListener("click", refresh);

  document.getElementById("purge-root").addEventListener("click", function () {
    if (!("caches" in window)) return;
    caches.keys().then(function (names) {
      var targets = names.filter(function (name) {
        return name.indexOf("onepass-root-") === 0 && name !== currentRootCache();
      });
      if (targets.length === 0) {
        setNote("没有旧入口缓存需要清理。");
        return;
      }
      if (!window.confirm("删除 " + targets.length + " 个旧入口缓存？\n" + targets.join("\n"))) return;
      deleteNames(targets).then(function (removed) {
        setNote("已删除 " + removed + " 个旧入口缓存。");
        refresh();
      });
    });
  });

  document.getElementById("purge-v0").addEventListener("click", function () {
    if (!("caches" in window)) return;
    caches.keys().then(function (names) {
      var targets = names.filter(function (name) {
        // v0 0.5.1 用 onepass-v0-* 前缀；更早的 0.4.x/0.5.0 用 1pass-*。
        return name.indexOf("onepass-v0-") === 0 || name.indexOf("1pass-") === 0 || name === "image-cache";
      });
      if (targets.length === 0) {
        setNote("没有 v0 缓存。");
        return;
      }
      if (
        !window.confirm(
          "删除 " + targets.length + " 个 v0 缓存？\n" + targets.join("\n") +
            "\n\n若仍在使用 v0 离线页面，删除后需要联网重新加载。",
        )
      ) {
        return;
      }
      deleteNames(targets).then(function (removed) {
        setNote("已删除 " + removed + " 个 v0 缓存。");
        refresh();
      });
    });
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("./sw.js", { scope: "./" })
      .then(function () {
        return navigator.serviceWorker.ready;
      })
      .then(function () {
        statusEl.textContent = navigator.serviceWorker.controller ? "已控制当前页面" : "已注册（等待控制）";
        refresh();
      })
      .catch(function (error) {
        statusEl.textContent = "注册失败：" + error.message;
      });
  } else {
    statusEl.textContent = "浏览器不支持 Service Worker";
  }

  refresh();
})();
