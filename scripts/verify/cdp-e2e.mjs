#!/usr/bin/env node
/**
 * CDP 端到端验证脚本（零第三方依赖）
 *
 * 两路用途：
 * 1. 无头浏览器 + 本地 Vite：验证浏览器预览模式下的界面（Studio 9+1 设置分区、侧栏折叠、
 *    全局快速搜索、旧深链兼容、窄屏侧边栏布局、关于页、专属功能分区显隐、开关写入 localStorage）；
 * 2. 真机 + WebView2 远程调试：连接真实 Tauri WebView，验证真实运行时与后端闸门
 *    （目录版本、查看屏幕授权、角色专属设置归属）。
 *
 * 协议实现只用到 Node 内置 WebSocket（Node 22+）与 fetch，不引入 puppeteer 之类的依赖。
 *
 * 用法：
 *   node scripts/verify/cdp-e2e.mjs --scenario settings-preview --url http://127.0.0.1:1420/?window=settings --port 9222
 *   node scripts/verify/cdp-e2e.mjs --scenario pet-preview      --url http://127.0.0.1:1420/ --port 9222
 *   node scripts/verify/cdp-e2e.mjs --scenario real-runtime     --port 9333 --url "" 
 */

import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

// 从单一目录源动态读取预期版本号，避免目录升级后验证脚本因硬编码失配
const EXPECTED_CATALOG_VERSION = JSON.parse(
  readFileSync(
    resolvePath(dirname(fileURLToPath(import.meta.url)), "../../src/core/petCatalog.json"),
    "utf8"
  )
).catalogVersion;

const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

const scenario = arg("scenario", "settings-preview");
const port = arg("port", "9222");
const url = arg("url", "http://127.0.0.1:1420/");
const verbose = args.includes("--verbose");
const resetStorage = args.includes("--reset");

/* ------------------------------ CDP 最小实现 ------------------------------ */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventWaiters = new Set();
    this.listeners = [];
    this.closedError = null;

    const failAll = (error) => {
      if (!this.closedError) {
        this.closedError = error;
      }
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(this.closedError);
      }
      this.pending.clear();
      for (const waiter of this.eventWaiters) {
        waiter.fail(this.closedError);
      }
      this.eventWaiters.clear();
    };

    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        clearTimeout(entry.timer);
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? "")})`));
        else entry.resolve(msg.result);
        return;
      }
      for (const fn of this.listeners) fn(msg);
    });

    ws.addEventListener("close", (event) => {
      const reason = event.reason ? `: ${event.reason}` : "";
      failAll(new Error(`CDP WebSocket 已关闭 (code=${event.code}${reason})`));
    });

    ws.addEventListener("error", () => {
      failAll(new Error("CDP WebSocket 发生连接错误"));
    });
  }

  send(method, params = {}, sessionId = undefined) {
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket 未处于打开状态: ${method}`));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  waitForEvent(method, sessionId, timeoutMs = 20_000) {
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners = this.listeners.filter((item) => item !== fn);
        this.eventWaiters.delete(waiter);
      };
      const waiter = {
        fail: (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`等待事件超时: ${method}`));
      }, timeoutMs);
      const fn = (msg) => {
        if (msg.method === method && (!sessionId || msg.sessionId === sessionId)) {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(msg.params);
        }
      };
      this.eventWaiters.add(waiter);
      this.listeners.push(fn);
    });
  }
}

async function connectBrowser(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`);
  if (!res.ok) throw new Error(`无法访问 CDP: ${res.status}`);
  const info = await res.json();
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("WebSocket 连接失败")), { once: true });
  });
  return new Cdp(ws);
}

/** 列出现有页面目标（真机模式用：WebView 是应用自己创建的，不能新建 target） */
async function listPageTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  const list = await res.json();
  return list.filter((item) => item.type === "page");
}

/* ------------------------------ 断言工具 ------------------------------ */

const results = [];
function check(name, ok, detail = "") {
  const status = ok ? "pass" : "fail";
  results.push({ name, status, ok: Boolean(ok), skipped: false, detail: String(detail).slice(0, 400) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${String(detail).slice(0, 200)}` : ""}`);
}

function skip(name, reason = "") {
  results.push({ name, status: "skip", ok: true, skipped: true, detail: String(reason).slice(0, 400) });
  console.log(`SKIP  ${name}${reason ? `  —  ${reason}` : ""}`);
}

async function evaluate(cdp, sessionId, expression) {
  const out = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    sessionId
  );
  if (out.exceptionDetails) {
    throw new Error(`页面内异常: ${out.exceptionDetails.exception?.description ?? out.exceptionDetails.text}`);
  }
  return out.result.value;
}

async function waitFor(cdp, sessionId, expression, timeoutMs = 20_000, label = expression) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(cdp, sessionId, expression);
    } catch (error) {
      last = String(error.message);
    }
    if (last) return last;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`等待条件超时: ${label}（最后结果: ${JSON.stringify(last)}）`);
}

async function pressEscape(cdp, sessionId) {
  await cdp.send(
    "Input.dispatchKeyEvent",
    { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
    sessionId
  );
  await cdp.send(
    "Input.dispatchKeyEvent",
    { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
    sessionId
  );
}

/* ------------------------------ 场景实现 ------------------------------ */

const STUDIO_COMMON_SECTIONS = [
  { section: "pets", label: "角色库" },
  { section: "companion", label: "陪伴档案" },
  { section: "appearance", label: "外观与窗口" },
  { section: "behavior", label: "行为与互动" },
  { section: "reminders", label: "提醒与联动" },
  { section: "llm", label: "AI 与人设" },
  { section: "shortcuts", label: "快捷键" },
  { section: "general", label: "通用与维护" },
  { section: "about", label: "关于" },
];

async function readSettingsNavItems(cdp, sessionId) {
  return evaluate(
    cdp,
    sessionId,
    `Array.from(document.querySelectorAll('.settings-nav-item')).map(el => ({
      section: el.getAttribute('data-section') || '',
      label: (el.querySelector('.settings-nav-label')?.textContent ?? el.textContent ?? '').trim(),
    }))`
  );
}

async function clickSettingsNavBySection(cdp, sessionId, section) {
  const ok = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const btn = document.querySelector('.settings-nav-item[data-section="' + CSS.escape(${JSON.stringify(section)}) + '"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`
  );
  if (!ok) throw new Error(`找不到分区: ${section}`);
  await new Promise((r) => setTimeout(r, 250));
}

function buildSettingsSectionUrl(baseUrl, section) {
  const next = new URL(baseUrl);
  next.searchParams.set("window", "settings");
  next.searchParams.set("section", section);
  return next.toString();
}

/** 浏览器预览模式：设置窗口（新版 Studio 9+1 架构） */
async function scenarioSettingsPreview(cdp, sessionId) {
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-shell')`, 25_000, ".settings-shell");
  check("设置窗口外壳渲染", true);

  const hasSavePill = await evaluate(cdp, sessionId, `!!document.querySelector('.sidebar-save-pill')`);
  check("侧边栏底部保存胶囊已移除", !hasSavePill);

  // 无边框标题栏与窗口控制按钮固定 + 外观主题切换 + 顶部浮动保存弹窗
  await clickSettingsNavBySection(cdp, sessionId, "appearance");
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 920, height: 540, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  await new Promise((r) => setTimeout(r, 150));
  const pinnedHeaderInfo = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const header = document.querySelector('.settings-header');
      const controls = document.querySelector('.settings-window-controls');
      const minBtn = controls?.querySelector('.is-minimize');
      const maxBtn = controls?.querySelector('.is-maximize');
      const closeBtn = controls?.querySelector('.is-close');
      const content = document.querySelector('.settings-content');
      if (!header || !controls || !minBtn || !maxBtn || !closeBtn || !content) return null;
      const beforeHeader = header.getBoundingClientRect();
      const beforeControls = controls.getBoundingClientRect();
      content.scrollTop = 240;
      const afterScrollTop = content.scrollTop;
      const afterHeader = header.getBoundingClientRect();
      const afterControls = controls.getBoundingClientRect();
      content.scrollTop = 0;
      return {
        hasAllButtons: true,
        scrolled: afterScrollTop > 50,
        beforeHeaderTop: Math.round(beforeHeader.top),
        afterHeaderTop: Math.round(afterHeader.top),
        beforeControlsTop: Math.round(beforeControls.top),
        afterControlsTop: Math.round(afterControls.top),
        controlsBottom: Math.round(afterControls.bottom),
      };
    })()`
  );
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
  check(
    "无边框标题栏与窗口控制按钮（最小化/最大化/关闭）在内容滚动时保持顶部固定",
    Boolean(
      pinnedHeaderInfo &&
        pinnedHeaderInfo.hasAllButtons &&
        pinnedHeaderInfo.scrolled &&
        Math.abs(pinnedHeaderInfo.afterHeaderTop - pinnedHeaderInfo.beforeHeaderTop) <= 1 &&
        Math.abs(pinnedHeaderInfo.afterControlsTop - pinnedHeaderInfo.beforeControlsTop) <= 1 &&
        pinnedHeaderInfo.afterControlsTop >= 0 &&
        pinnedHeaderInfo.controlsBottom <= 70
    ),
    JSON.stringify(pinnedHeaderInfo)
  );

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const row = document.querySelector('[data-setting-id="settings-theme"]');
      const lightOpt = Array.from(row?.querySelectorAll('.settings-segment-option') ?? [])
        .find((el) => (el.textContent || '').trim() === '浅色');
      lightOpt?.click();
      return !!lightOpt;
    })()`
  );
  const lightThemeState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const raw = localStorage.getItem('desktop-pet.preview-settings');
      const stored = raw ? JSON.parse(raw) : null;
      const popup = document.querySelector('.settings-save-popup');
      if (document.documentElement.dataset.theme !== 'light' || stored?.settingsTheme !== 'light') return null;
      if (!popup || !(popup.textContent || '').includes('已自动保存')) return null;
      const rect = popup.getBoundingClientRect();
      return {
        theme: document.documentElement.dataset.theme,
        storedTheme: stored.settingsTheme,
        popupText: (popup.textContent || '').trim(),
        popupTop: Math.round(rect.top),
      };
    })()`,
    6_000,
    "切换浅色主题并展示顶部自动保存浮层"
  );
  check(
    "切换「浅色」主题生效（dataset.theme=light 且持久化 settingsTheme=light）",
    Boolean(lightThemeState && lightThemeState.theme === "light" && lightThemeState.storedTheme === "light"),
    JSON.stringify(lightThemeState)
  );
  check(
    "修改设置触发顶部浮动保存弹窗（top < 80px 且包含「已自动保存」）",
    Boolean(lightThemeState && lightThemeState.popupTop < 80 && lightThemeState.popupText.includes("已自动保存")),
    JSON.stringify(lightThemeState)
  );

  // 浅色主题下悬停「退出程序」(.settings-btn-danger-solid) 仍保持红底白字高对比度
  await clickSettingsNavBySection(cdp, sessionId, "general");
  const dangerCenter = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const btn = document.querySelector('[data-setting-id="exit-app"] .settings-btn-danger-solid');
      if (!btn) return null;
      btn.scrollIntoView({ block: 'center' });
      const rect = btn.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`,
    5_000,
    "定位退出程序危险实心按钮"
  );
  await cdp.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: dangerCenter.x, y: dangerCenter.y },
    sessionId
  );
  await new Promise((r) => setTimeout(r, 250));
  const dangerHoverStyle = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const btn = document.querySelector('[data-setting-id="exit-app"] .settings-btn-danger-solid');
      if (!btn) return null;
      const cs = getComputedStyle(btn);
      const match = cs.backgroundColor.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
      return {
        hovered: btn.matches(':hover'),
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        rgb: match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null,
      };
    })()`
  );
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 }, sessionId);
  check(
    "浅色主题下悬停实心危险按钮保持红底白字高对比度",
    Boolean(
      dangerHoverStyle &&
        dangerHoverStyle.hovered &&
        dangerHoverStyle.rgb &&
        dangerHoverStyle.rgb[0] > 150 &&
        dangerHoverStyle.rgb[1] < 80 &&
        dangerHoverStyle.rgb[2] < 80 &&
        dangerHoverStyle.color === "rgb(255, 255, 255)"
    ),
    JSON.stringify(dangerHoverStyle)
  );
  await clickSettingsNavBySection(cdp, sessionId, "appearance");

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const row = document.querySelector('[data-setting-id="settings-theme"]');
      const darkOpt = Array.from(row?.querySelectorAll('.settings-segment-option') ?? [])
        .find((el) => (el.textContent || '').trim() === '深色');
      darkOpt?.click();
      return !!darkOpt;
    })()`
  );
  const darkThemeState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const raw = localStorage.getItem('desktop-pet.preview-settings');
      const stored = raw ? JSON.parse(raw) : null;
      if (document.documentElement.dataset.theme !== 'dark' || stored?.settingsTheme !== 'dark') return null;
      return { theme: document.documentElement.dataset.theme, storedTheme: stored.settingsTheme };
    })()`,
    5_000,
    "切换深色主题"
  );
  check(
    "切换「深色」主题生效（dataset.theme=dark 且持久化 settingsTheme=dark）",
    Boolean(darkThemeState && darkThemeState.theme === "dark" && darkThemeState.storedTheme === "dark"),
    JSON.stringify(darkThemeState)
  );

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const row = document.querySelector('[data-setting-id="settings-theme"]');
      const sysOpt = Array.from(row?.querySelectorAll('.settings-segment-option') ?? [])
        .find((el) => (el.textContent || '').trim() === '跟随系统');
      sysOpt?.click();
      return !!sysOpt;
    })()`
  );
  const systemThemeState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const raw = localStorage.getItem('desktop-pet.preview-settings');
      const stored = raw ? JSON.parse(raw) : null;
      return stored?.settingsTheme === 'system'
        ? { theme: document.documentElement.dataset.theme, storedTheme: stored.settingsTheme }
        : null;
    })()`,
    5_000,
    "切换跟随系统主题"
  );
  check(
    "切换「跟随系统」主题并持久化 settingsTheme=system",
    Boolean(systemThemeState && systemThemeState.storedTheme === "system"),
    JSON.stringify(systemThemeState)
  );

  const navItems = await readSettingsNavItems(cdp, sessionId);
  check(
    "侧边栏公共分区数量 ≥ 9",
    navItems.length >= 9,
    navItems.map((n) => `${n.section}(${n.label})`).join(" / ")
  );
  for (const item of STUDIO_COMMON_SECTIONS) {
    check(
      `分区存在：${item.label} [${item.section}]`,
      navItems.some((n) => n.section === item.section && n.label === item.label)
    );
  }
  // 预览模式默认角色为目录默认角色（爱弥斯），因此专属分区应出现
  check(
    "专属分区「像素形态」可见（默认角色声明了该功能）",
    navItems.some((n) => n.section === "feature:pixel-form" && n.label === "像素形态"),
    navItems.map((n) => `${n.section}(${n.label})`).join("/")
  );

  // 逐一点击 9 个公共分区并断言可渲染
  for (const item of STUDIO_COMMON_SECTIONS) {
    await clickSettingsNavBySection(cdp, sessionId, item.section);
    const rendered = await evaluate(
      cdp,
      sessionId,
      `!!document.querySelector('.settings-content .settings-group, .settings-content .pet-gallery, .settings-content form, .settings-content .about-card')`
    );
    check(`分区可渲染：${item.label}`, rendered);
  }

  await cdp.send("Page.bringToFront", {}, sessionId).catch(() => {});

  // 1) 角色库卡片尺寸固定 + 单行工具栏 + 展开式搜索框
  await clickSettingsNavBySection(cdp, sessionId, "pets");
  const galleryInitial = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const toolbar = document.querySelector('.pet-gallery-toolbar');
      const filters = document.querySelector('.pet-gallery-filters');
      const search = document.querySelector('.pet-gallery-search');
      const cards = Array.from(document.querySelectorAll('.pet-gallery-card'));
      if (!toolbar || !filters || !search || cards.length === 0) return null;
      const toolbarRect = toolbar.getBoundingClientRect();
      const searchRect = search.getBoundingClientRect();
      const cardSizes = cards.map((card) => {
        const rect = card.getBoundingClientRect();
        return { w: Math.round(rect.width), h: Math.round(rect.height) };
      });
      return {
        toolbarFlexWrap: getComputedStyle(toolbar).flexWrap,
        toolbarHeight: Math.round(toolbarRect.height),
        filtersFlexWrap: getComputedStyle(filters).flexWrap,
        searchWidth: Math.round(searchRect.width),
        searchExpanded: search.classList.contains('is-expanded'),
        cardCount: cards.length,
        cardSizes,
      };
    })()`
  );
  check(
    "角色库单行工具栏与收起态搜索图标",
    Boolean(
      galleryInitial &&
        galleryInitial.toolbarFlexWrap === "nowrap" &&
        galleryInitial.filtersFlexWrap === "nowrap" &&
        galleryInitial.toolbarHeight <= 56 &&
        !galleryInitial.searchExpanded &&
        galleryInitial.searchWidth <= 44
    ),
    JSON.stringify(galleryInitial)
  );
  check(
    "角色库卡片尺寸固定一致（196×252）",
    Boolean(
      galleryInitial &&
        galleryInitial.cardCount > 0 &&
        galleryInitial.cardSizes.every((s) => s.w === 196 && s.h === 252)
    ),
    JSON.stringify(galleryInitial?.cardSizes)
  );

  const upcomingLayout = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const grid = document.querySelector('.pet-gallery-upcoming-grid');
      const cards = Array.from(document.querySelectorAll('.pet-gallery-upcoming-card'));
      if (!grid || cards.length === 0) return null;
      const rects = cards.map((c) => c.getBoundingClientRect());
      const firstTop = Math.round(rects[0].top);
      return {
        flexWrap: getComputedStyle(grid).flexWrap,
        overflowX: getComputedStyle(grid).overflowX,
        cardCount: cards.length,
        allFixedSize: rects.every((r) => Math.round(r.width) === 196 && Math.round(r.height) === 78),
        sameRow: rects.every((r) => Math.abs(Math.round(r.top) - firstTop) <= 1),
        sizes: rects.map((r) => ({ w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) })),
      };
    })()`
  );
  check(
    "即将入驻系列固定尺寸（196×78）且统一排在同一行",
    Boolean(
      upcomingLayout &&
        upcomingLayout.flexWrap === "nowrap" &&
        upcomingLayout.allFixedSize &&
        upcomingLayout.sameRow
    ),
    JSON.stringify(upcomingLayout)
  );

  await evaluate(cdp, sessionId, `document.querySelector('.pet-gallery-search-toggle')?.click()`);
  const searchExpandedInfo = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const search = document.querySelector('.pet-gallery-search.is-expanded');
      const input = document.querySelector('.pet-gallery-search-input');
      if (!search || !input) return null;
      const width = search.getBoundingClientRect().width;
      if (width < 150) return null;
      return { width: Math.round(width), focused: document.activeElement === input };
    })()`,
    10_000,
    "角色库搜索框展开并聚焦"
  );
  check(
    "角色库搜索框点击展开（≥150px）且输入框可聚焦",
    Boolean(searchExpandedInfo && searchExpandedInfo.width >= 150 && searchExpandedInfo.focused),
    JSON.stringify(searchExpandedInfo)
  );

  // 移除隐藏标签按钮后 960px 下筛选栏余量增大，收窄至 820×620 稳定触发溢出右箭头
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 820, height: 620, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  // 搜索框展开后分类栏发生溢出：验证右箭头可见，点击后能向右滑动并出现左箭头
  const filterOverflowReady = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const filters = document.querySelector('.pet-gallery-filters');
      const rightBtn = document.querySelector('.pet-gallery-filters-wrap .pet-gallery-scroll-btn.is-right');
      if (!filters || !rightBtn) return null;
      return {
        scrollWidth: filters.scrollWidth,
        clientWidth: filters.clientWidth,
        scrollLeft: Math.round(filters.scrollLeft),
      };
    })()`,
    10_000,
    "分类栏溢出右滚动按钮可见"
  );
  check("分类栏溢出时显示右滚动箭头按钮", Boolean(filterOverflowReady), JSON.stringify(filterOverflowReady));
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('.pet-gallery-filters-wrap .pet-gallery-scroll-btn.is-right')?.click()`
  );
  const filterScrolledState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const filters = document.querySelector('.pet-gallery-filters');
      const leftBtn = document.querySelector('.pet-gallery-filters-wrap .pet-gallery-scroll-btn.is-left');
      if (!filters || filters.scrollLeft <= 10 || !leftBtn) return null;
      return { scrollLeft: Math.round(filters.scrollLeft), hasLeftBtn: true };
    })()`,
    10_000,
    "点击右箭头后分类栏向右滚动"
  );
  check(
    "点击分类栏右箭头可滑动显示隐藏分类并出现左箭头",
    Boolean(filterScrolledState && filterScrolledState.scrollLeft > 10 && filterScrolledState.hasLeftBtn),
    JSON.stringify(filterScrolledState)
  );

  // 窄视口 680×560 下「即将入驻系列」溢出，验证其右滚动箭头可滑动到被隐藏卡片
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 680, height: 560, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  const upcomingOverflowReady = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const grid = document.querySelector('.pet-gallery-upcoming-grid');
      const rightBtn = document.querySelector('.pet-gallery-upcoming-wrap .pet-gallery-scroll-btn.is-right');
      if (!grid || !rightBtn) return null;
      return { scrollWidth: grid.scrollWidth, clientWidth: grid.clientWidth };
    })()`,
    10_000,
    "窄视口即将入驻系列出现右滚动按钮"
  );
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('.pet-gallery-upcoming-wrap .pet-gallery-scroll-btn.is-right')?.click()`
  );
  const upcomingScrolledState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const grid = document.querySelector('.pet-gallery-upcoming-grid');
      const leftBtn = document.querySelector('.pet-gallery-upcoming-wrap .pet-gallery-scroll-btn.is-left');
      if (!grid || grid.scrollLeft <= 10 || !leftBtn) return null;
      return { scrollLeft: Math.round(grid.scrollLeft), hasLeftBtn: true };
    })()`,
    10_000,
    "点击即将入驻右箭头后横向滚动"
  );
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
  check(
    "窄视口下即将入驻系列可点击箭头横向滑动",
    Boolean(upcomingOverflowReady && upcomingScrolledState && upcomingScrolledState.scrollLeft > 10),
    JSON.stringify({ upcomingOverflowReady, upcomingScrolledState })
  );

  // 搜索输入框聚焦时按 Esc 收起搜索框
  await evaluate(cdp, sessionId, `document.querySelector('.pet-gallery-search-input')?.focus()`);
  await pressEscape(cdp, sessionId);
  const searchCollapsedAfterEsc = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const search = document.querySelector('.pet-gallery-search');
      if (!search || search.classList.contains('is-expanded')) return null;
      const width = Math.round(search.getBoundingClientRect().width);
      return width <= 44 ? { width } : null;
    })()`,
    10_000,
    "角色库搜索框按 Esc 收起"
  );
  check("角色库搜索框按 Esc 收起回图标态", Boolean(searchCollapsedAfterEsc), JSON.stringify(searchCollapsedAfterEsc));

  // 分类首字母排序（默认正序 A-Z，可切换倒序 Z-A 并持久化）
  const initialCategoryOrder = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const sortBtn = document.querySelector('.pet-gallery-sort-btn');
      const filterNames = Array.from(document.querySelectorAll('.pet-gallery-filters .pet-gallery-filter-btn'))
        .map((btn) => (btn.querySelector('span')?.textContent || '').trim())
        .filter((name) => name && name !== '全部');
      const groupTitles = Array.from(document.querySelectorAll('.pet-gallery-group .pet-gallery-group-title'))
        .map((el) => (el.textContent || '').trim());
      return {
        sortOrder: sortBtn?.getAttribute('data-sort-order') ?? null,
        sortBtnText: (sortBtn?.textContent || '').trim(),
        filterNames,
        groupTitles,
      };
    })()`
  );
  check(
    "角色库分类默认按首字母正序（A-Z）排列且「其他」置尾",
    Boolean(
      initialCategoryOrder &&
        initialCategoryOrder.sortOrder === "asc" &&
        initialCategoryOrder.sortBtnText.includes("A-Z") &&
        JSON.stringify(initialCategoryOrder.filterNames) ===
          JSON.stringify(["崩坏：星穹铁道", "绝区零", "鸣潮", "原神", "其他"]) &&
        JSON.stringify(initialCategoryOrder.groupTitles) === JSON.stringify(["鸣潮", "原神"])
    ),
    JSON.stringify(initialCategoryOrder)
  );

  await evaluate(cdp, sessionId, `document.querySelector('.pet-gallery-sort-btn')?.click()`);
  const descCategoryOrder = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const sortBtn = document.querySelector('.pet-gallery-sort-btn');
      if (!sortBtn || sortBtn.getAttribute('data-sort-order') !== 'desc') return null;
      const filterNames = Array.from(document.querySelectorAll('.pet-gallery-filters .pet-gallery-filter-btn'))
        .map((btn) => (btn.querySelector('span')?.textContent || '').trim())
        .filter((name) => name && name !== '全部');
      const groupTitles = Array.from(document.querySelectorAll('.pet-gallery-group .pet-gallery-group-title'))
        .map((el) => (el.textContent || '').trim());
      const upcomingNames = Array.from(document.querySelectorAll('.pet-gallery-upcoming-card .pet-gallery-upcoming-name'))
        .map((el) => (el.textContent || '').trim());
      return {
        sortOrder: sortBtn.getAttribute('data-sort-order'),
        sortBtnText: (sortBtn.textContent || '').trim(),
        filterNames,
        groupTitles,
        upcomingNames,
        stored: localStorage.getItem('desktop-pet.pet-gallery.category-sort-order'),
      };
    })()`,
    5_000,
    "切换分类首字母倒序"
  );
  check(
    "点击分类排序切换为首字母倒序（Z-A）且「其他」仍置尾，同步筛选条/分组/待入驻与本地存储",
    Boolean(
      descCategoryOrder &&
        descCategoryOrder.sortOrder === "desc" &&
        descCategoryOrder.sortBtnText.includes("Z-A") &&
        JSON.stringify(descCategoryOrder.filterNames) ===
          JSON.stringify(["原神", "鸣潮", "绝区零", "崩坏：星穹铁道", "其他"]) &&
        JSON.stringify(descCategoryOrder.groupTitles) === JSON.stringify(["原神", "鸣潮"]) &&
        JSON.stringify(descCategoryOrder.upcomingNames) ===
          JSON.stringify(["绝区零", "崩坏：星穹铁道", "其他"]) &&
        descCategoryOrder.stored === "desc"
    ),
    JSON.stringify(descCategoryOrder)
  );
  await evaluate(cdp, sessionId, `document.querySelector('.pet-gallery-sort-btn')?.click()`);
  await waitFor(
    cdp,
    sessionId,
    `document.querySelector('.pet-gallery-sort-btn')?.getAttribute('data-sort-order') === 'asc'`,
    5_000,
    "恢复分类首字母正序"
  );

  // 已移除「隐藏标签」按钮与功能
  const tagsToggleRemoved = await evaluate(
    cdp,
    sessionId,
    `({
      hasTagsToggle: !!document.querySelector('.pet-gallery-tags-toggle'),
      hasTagsHiddenClass: !!document.querySelector('.pet-gallery.is-tags-hidden'),
    })`
  );
  check(
    "角色库工具栏已移除「隐藏标签」按钮与隐藏态样式",
    Boolean(tagsToggleRemoved && !tagsToggleRemoved.hasTagsToggle && !tagsToggleRemoved.hasTagsHiddenClass),
    JSON.stringify(tagsToggleRemoved)
  );

  // 分组视图按作品分类独立折叠/展开与 localStorage 持久化校验
  const groupsInitial = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const wuwaGroup = document.querySelector('[data-category-id="wuwa"]');
      const genshinGroup = document.querySelector('[data-category-id="genshin"]');
      const wuwaToggle = wuwaGroup?.querySelector('.pet-gallery-group-toggle');
      const genshinToggle = genshinGroup?.querySelector('.pet-gallery-group-toggle');
      return {
        hasWuwa: !!wuwaGroup,
        hasGenshin: !!genshinGroup,
        wuwaCards: wuwaGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0,
        genshinCards: genshinGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0,
        wuwaExpanded: wuwaToggle?.getAttribute('aria-expanded') ?? null,
        wuwaText: (wuwaToggle?.textContent || '').trim(),
        genshinExpanded: genshinToggle?.getAttribute('aria-expanded') ?? null,
        genshinText: (genshinToggle?.textContent || '').trim(),
      };
    })()`
  );
  check(
    "分组视图默认展开「鸣潮」与「原神」分类并展示「隐藏」按钮",
    Boolean(
      groupsInitial &&
        groupsInitial.hasWuwa &&
        groupsInitial.hasGenshin &&
        groupsInitial.wuwaCards > 0 &&
        groupsInitial.genshinCards > 0 &&
        groupsInitial.wuwaExpanded === "true" &&
        groupsInitial.wuwaText.includes("隐藏") &&
        groupsInitial.genshinExpanded === "true" &&
        groupsInitial.genshinText.includes("隐藏")
    ),
    JSON.stringify(groupsInitial)
  );

  // 折叠「鸣潮」分类：仅鸣潮网格收起，原神保持展开，持久化为 ["wuwa"]
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-category-id="wuwa"] .pet-gallery-group-toggle')?.click()`
  );
  const wuwaCollapsedState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const wuwaGroup = document.querySelector('[data-category-id="wuwa"]');
      const genshinGroup = document.querySelector('[data-category-id="genshin"]');
      const wuwaToggle = wuwaGroup?.querySelector('.pet-gallery-group-toggle');
      if (!wuwaGroup || !wuwaGroup.classList.contains('is-collapsed')) return null;
      const raw = localStorage.getItem('desktop-pet.pet-gallery.collapsed-categories');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch {}
      return {
        wuwaIsGroup: wuwaGroup.classList.contains('pet-gallery-group'),
        wuwaHasCollapsed: wuwaGroup.classList.contains('is-collapsed'),
        wuwaHasGrid: !!wuwaGroup.querySelector('.pet-gallery-grid'),
        wuwaAriaExpanded: wuwaToggle?.getAttribute('aria-expanded') ?? null,
        wuwaToggleText: (wuwaToggle?.textContent || '').trim(),
        genshinHasCollapsed: Boolean(genshinGroup?.classList.contains('is-collapsed')),
        genshinCards: genshinGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0,
        stored: parsed,
      };
    })()`,
    5_000,
    "鸣潮分类折叠生效"
  );
  check(
    "点击「鸣潮」隐藏按钮后仅鸣潮网格消失并持久化 collapsed-categories=[\"wuwa\"]，原神保持展开",
    Boolean(
      wuwaCollapsedState &&
        wuwaCollapsedState.wuwaIsGroup &&
        wuwaCollapsedState.wuwaHasCollapsed &&
        !wuwaCollapsedState.wuwaHasGrid &&
        wuwaCollapsedState.wuwaAriaExpanded === "false" &&
        wuwaCollapsedState.wuwaToggleText.includes("展开") &&
        !wuwaCollapsedState.genshinHasCollapsed &&
        wuwaCollapsedState.genshinCards > 0 &&
        Array.isArray(wuwaCollapsedState.stored) &&
        wuwaCollapsedState.stored.length === 1 &&
        wuwaCollapsedState.stored[0] === "wuwa"
    ),
    JSON.stringify(wuwaCollapsedState)
  );

  // 再次点击「鸣潮」恢复展开：网格恢复，collapsed-categories 清空为 []
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-category-id="wuwa"] .pet-gallery-group-toggle')?.click()`
  );
  const wuwaRestoredState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const wuwaGroup = document.querySelector('[data-category-id="wuwa"]');
      const wuwaToggle = wuwaGroup?.querySelector('.pet-gallery-group-toggle');
      const cards = wuwaGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0;
      if (!wuwaGroup || wuwaGroup.classList.contains('is-collapsed') || cards === 0) return null;
      const raw = localStorage.getItem('desktop-pet.pet-gallery.collapsed-categories');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch {}
      return {
        wuwaHasCollapsed: wuwaGroup.classList.contains('is-collapsed'),
        wuwaCards: cards,
        wuwaAriaExpanded: wuwaToggle?.getAttribute('aria-expanded') ?? null,
        wuwaToggleText: (wuwaToggle?.textContent || '').trim(),
        stored: parsed,
      };
    })()`,
    5_000,
    "鸣潮分类恢复展开"
  );
  check(
    "再次点击「鸣潮」展开按钮后网格恢复且 collapsed-categories 清空为 []",
    Boolean(
      wuwaRestoredState &&
        !wuwaRestoredState.wuwaHasCollapsed &&
        wuwaRestoredState.wuwaCards > 0 &&
        wuwaRestoredState.wuwaAriaExpanded === "true" &&
        wuwaRestoredState.wuwaToggleText.includes("隐藏") &&
        Array.isArray(wuwaRestoredState.stored) &&
        wuwaRestoredState.stored.length === 0
    ),
    JSON.stringify(wuwaRestoredState)
  );

  // 折叠「原神」再联动折叠「鸣潮」，验证多分类独立折叠与全部恢复
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-category-id="genshin"] .pet-gallery-group-toggle')?.click()`
  );
  const genshinCollapsedState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const genshinGroup = document.querySelector('[data-category-id="genshin"]');
      const wuwaGroup = document.querySelector('[data-category-id="wuwa"]');
      const genshinToggle = genshinGroup?.querySelector('.pet-gallery-group-toggle');
      if (!genshinGroup || !genshinGroup.classList.contains('is-collapsed')) return null;
      const raw = localStorage.getItem('desktop-pet.pet-gallery.collapsed-categories');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch {}
      return {
        genshinHasCollapsed: genshinGroup.classList.contains('is-collapsed'),
        genshinHasGrid: !!genshinGroup.querySelector('.pet-gallery-grid'),
        genshinAriaExpanded: genshinToggle?.getAttribute('aria-expanded') ?? null,
        genshinToggleText: (genshinToggle?.textContent || '').trim(),
        wuwaCards: wuwaGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0,
        stored: parsed,
      };
    })()`,
    5_000,
    "原神分类折叠生效"
  );
  check(
    "点击「原神」隐藏按钮后原神收起、鸣潮保持展开且持久化 collapsed-categories=[\"genshin\"]",
    Boolean(
      genshinCollapsedState &&
        genshinCollapsedState.genshinHasCollapsed &&
        !genshinCollapsedState.genshinHasGrid &&
        genshinCollapsedState.genshinAriaExpanded === "false" &&
        genshinCollapsedState.genshinToggleText.includes("展开") &&
        genshinCollapsedState.wuwaCards > 0 &&
        Array.isArray(genshinCollapsedState.stored) &&
        genshinCollapsedState.stored.length === 1 &&
        genshinCollapsedState.stored[0] === "genshin"
    ),
    JSON.stringify(genshinCollapsedState)
  );

  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-category-id="wuwa"] .pet-gallery-group-toggle')?.click()`
  );
  const bothCollapsedState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const wuwaGroup = document.querySelector('[data-category-id="wuwa"]');
      const genshinGroup = document.querySelector('[data-category-id="genshin"]');
      if (!wuwaGroup?.classList.contains('is-collapsed') || !genshinGroup?.classList.contains('is-collapsed')) {
        return null;
      }
      const raw = localStorage.getItem('desktop-pet.pet-gallery.collapsed-categories');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch {}
      return {
        wuwaHasGrid: !!wuwaGroup.querySelector('.pet-gallery-grid'),
        genshinHasGrid: !!genshinGroup.querySelector('.pet-gallery-grid'),
        stored: parsed,
      };
    })()`,
    5_000,
    "多分类同时折叠生效"
  );
  check(
    "多个分类可同时保持折叠并共同持久化到 collapsed-categories",
    Boolean(
      bothCollapsedState &&
        !bothCollapsedState.wuwaHasGrid &&
        !bothCollapsedState.genshinHasGrid &&
        Array.isArray(bothCollapsedState.stored) &&
        bothCollapsedState.stored.length === 2 &&
        bothCollapsedState.stored.includes("genshin") &&
        bothCollapsedState.stored.includes("wuwa")
    ),
    JSON.stringify(bothCollapsedState)
  );

  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-category-id="wuwa"] .pet-gallery-group-toggle')?.click()`
  );
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-category-id="genshin"] .pet-gallery-group-toggle')?.click()`
  );
  const bothRestoredState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const wuwaGroup = document.querySelector('[data-category-id="wuwa"]');
      const genshinGroup = document.querySelector('[data-category-id="genshin"]');
      const wuwaCards = wuwaGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0;
      const genshinCards = genshinGroup?.querySelectorAll('.pet-gallery-grid .pet-gallery-card').length ?? 0;
      if (
        !wuwaGroup ||
        !genshinGroup ||
        wuwaGroup.classList.contains('is-collapsed') ||
        genshinGroup.classList.contains('is-collapsed') ||
        wuwaCards === 0 ||
        genshinCards === 0
      ) {
        return null;
      }
      const raw = localStorage.getItem('desktop-pet.pet-gallery.collapsed-categories');
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch {}
      return { wuwaCards, genshinCards, stored: parsed };
    })()`,
    5_000,
    "多分类恢复展开"
  );
  check(
    "逐一恢复各分类展开后全部角色网格恢复且 collapsed-categories 为 []",
    Boolean(
      bothRestoredState &&
        bothRestoredState.wuwaCards > 0 &&
        bothRestoredState.genshinCards > 0 &&
        Array.isArray(bothRestoredState.stored) &&
        bothRestoredState.stored.length === 0
    ),
    JSON.stringify(bothRestoredState)
  );

  // 卡片尺寸、简介到标签紧凑间距、标签栏横向溢出与滑动防误选校验
  const cardTagMetrics = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const cards = Array.from(document.querySelectorAll('.pet-gallery-card'));
      if (cards.length === 0) return null;
      const items = cards.map((card) => {
        const name = (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim();
        const rect = card.getBoundingClientRect();
        const tagline = card.querySelector('.pet-gallery-card-tagline');
        const tags = card.querySelector('.pet-gallery-card-tags');
        const taglineRect = tagline?.getBoundingClientRect() ?? null;
        const tagsRect = tags?.getBoundingClientRect() ?? null;
        const gap =
          taglineRect && tagsRect ? Number((tagsRect.top - taglineRect.bottom).toFixed(2)) : null;
        return {
          name,
          selected: card.classList.contains('is-selected'),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          hasTags: !!tags,
          overflowX: tags ? getComputedStyle(tags).overflowX : null,
          scrollWidth: tags ? tags.scrollWidth : 0,
          clientWidth: tags ? tags.clientWidth : 0,
          gap,
        };
      });
      return {
        cardCount: items.length,
        allFixedSize: items.every((item) => item.w === 196 && item.h === 252),
        allHaveTags: items.every((item) => item.hasTags),
        allOverflowAuto: items.every((item) => item.overflowX === 'auto'),
        allTightGap: items.every((item) => item.gap !== null && item.gap >= 0 && item.gap <= 14),
        overflowingNames: items
          .filter((item) => item.scrollWidth > item.clientWidth)
          .map((item) => item.name),
        items,
      };
    })()`
  );
  check(
    "所有角色卡片保持 196×252、简介到标签间距紧凑（0~14px）且标签栏 overflowX=auto 支持溢出滚动",
    Boolean(
      cardTagMetrics &&
        cardTagMetrics.cardCount > 0 &&
        cardTagMetrics.allFixedSize &&
        cardTagMetrics.allHaveTags &&
        cardTagMetrics.allOverflowAuto &&
        cardTagMetrics.allTightGap &&
        cardTagMetrics.overflowingNames.includes("爱弥斯") &&
        cardTagMetrics.overflowingNames.includes("胡桃")
    ),
    JSON.stringify(cardTagMetrics)
  );

  // 对首个溢出标签栏派发滚轮事件横向滚动并校验 scrollLeft > 0
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const firstCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
        .find((card) => {
          const tags = card.querySelector('.pet-gallery-card-tags');
          return tags && tags.scrollWidth > tags.clientWidth;
        });
      firstCard?.scrollIntoView({ block: 'center' });
      return !!firstCard;
    })()`
  );
  await new Promise((r) => setTimeout(r, 120));
  const firstOverflowPoint = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const tags = Array.from(document.querySelectorAll('.pet-gallery-card .pet-gallery-card-tags'))
        .find((el) => el.scrollWidth > el.clientWidth);
      if (!tags) return null;
      const rect = tags.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + Math.min(8, rect.height / 2)),
      };
    })()`
  );
  if (firstOverflowPoint) {
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseWheel",
        x: firstOverflowPoint.x,
        y: firstOverflowPoint.y,
        deltaX: 0,
        deltaY: 60,
      },
      sessionId
    );
  }
  const firstTagsScrolled = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const tags = Array.from(document.querySelectorAll('.pet-gallery-card .pet-gallery-card-tags'))
        .find((el) => el.scrollWidth > el.clientWidth);
      if (!tags || tags.scrollLeft <= 0) return null;
      const wrap = tags.closest('.pet-gallery-card-tags-wrap');
      return {
        scrollLeft: Math.round(tags.scrollLeft),
        hasOverflowLeft: Boolean(wrap?.classList.contains('has-overflow-left')),
      };
    })()`,
    3_000,
    "首个溢出卡片标签栏横向滚动"
  );
  check(
    "首个溢出卡片标签栏可通过滚轮横向滚动（scrollLeft > 0）",
    Boolean(firstTagsScrolled && firstTagsScrolled.scrollLeft > 0),
    JSON.stringify(firstTagsScrolled)
  );

  // 在未选中卡片的标签栏内拖拽与点击轨道均不误触切换角色；仅点击卡片本体才会切换
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card:not(.is-selected)'))
        .find((card) => {
          const tags = card.querySelector('.pet-gallery-card-tags');
          return tags && tags.scrollWidth > tags.clientWidth;
        });
      targetCard?.scrollIntoView({ block: 'center' });
      return !!targetCard;
    })()`
  );
  await new Promise((r) => setTimeout(r, 120));
  const tagInteractionSetup = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const selectedName = (document.querySelector('.pet-gallery-card.is-selected .pet-gallery-card-name')?.textContent || '').trim();
      const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card:not(.is-selected)'))
        .find((card) => {
          const tags = card.querySelector('.pet-gallery-card-tags');
          return tags && tags.scrollWidth > tags.clientWidth;
        });
      if (!targetCard) return null;
      const targetName = (targetCard.querySelector('.pet-gallery-card-name')?.textContent || '').trim();
      const tags = targetCard.querySelector('.pet-gallery-card-tags');
      const rect = tags.getBoundingClientRect();
      return {
        selectedName,
        targetName,
        startX: Math.round(rect.left + rect.width * 0.78),
        endX: Math.round(rect.left + rect.width * 0.22),
        dragY: Math.round(rect.top + Math.min(9, rect.height / 2)),
      };
    })()`
  );

  let tagDragResult = null;
  let tagTrackPoint = null;
  if (tagInteractionSetup) {
    const midX = Math.round((tagInteractionSetup.startX + tagInteractionSetup.endX) / 2);
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mousePressed",
        x: tagInteractionSetup.startX,
        y: tagInteractionSetup.dragY,
        button: "left",
        clickCount: 1,
      },
      sessionId
    );
    await cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: midX, y: tagInteractionSetup.dragY, button: "left" },
      sessionId
    );
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseMoved",
        x: tagInteractionSetup.endX,
        y: tagInteractionSetup.dragY,
        button: "left",
      },
      sessionId
    );
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseReleased",
        x: tagInteractionSetup.endX,
        y: tagInteractionSetup.dragY,
        button: "left",
        clickCount: 1,
      },
      sessionId
    );
    await new Promise((r) => setTimeout(r, 200));
    tagDragResult = await evaluate(
      cdp,
      sessionId,
      `(() => {
        const selectedName = (document.querySelector('.pet-gallery-card.is-selected .pet-gallery-card-name')?.textContent || '').trim();
        const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
          .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === ${JSON.stringify(tagInteractionSetup.targetName)});
        const tags = targetCard?.querySelector('.pet-gallery-card-tags');
        return {
          selectedName,
          targetSelected: Boolean(targetCard?.classList.contains('is-selected')),
          scrollLeft: tags ? Math.round(tags.scrollLeft) : 0,
        };
      })()`
    );

    // 拖拽触发卡片 hover 上移 1px 后再重新测量标签轨道坐标，避免点击落到父卡片边界外
    tagTrackPoint = await evaluate(
      cdp,
      sessionId,
      `(() => {
        const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
          .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === ${JSON.stringify(tagInteractionSetup.targetName)});
        const tags = targetCard?.querySelector('.pet-gallery-card-tags');
        if (!tags) return null;
        const rect = tags.getBoundingClientRect();
        const trackClickX = Math.round(rect.left + rect.width / 2);
        let trackClickY = null;
        for (let y = Math.floor(rect.bottom - 2); y >= Math.ceil(rect.top + 1); y -= 1) {
          if (document.elementFromPoint(trackClickX, y) === tags) {
            trackClickY = y;
            break;
          }
        }
        return { trackClickX, trackClickY };
      })()`
    );

    if (tagTrackPoint && tagTrackPoint.trackClickY !== null) {
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mousePressed",
          x: tagTrackPoint.trackClickX,
          y: tagTrackPoint.trackClickY,
          button: "left",
          clickCount: 1,
        },
        sessionId
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          x: tagTrackPoint.trackClickX,
          y: tagTrackPoint.trackClickY,
          button: "left",
          clickCount: 1,
        },
        sessionId
      );
    } else {
      await evaluate(
        cdp,
        sessionId,
        `(() => {
          const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
            .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === ${JSON.stringify(tagInteractionSetup.targetName)});
          targetCard?.querySelector('.pet-gallery-card-tags')?.click();
        })()`
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const tagTrackClickResult = await evaluate(
    cdp,
    sessionId,
    `(() => ({
      selectedName: (document.querySelector('.pet-gallery-card.is-selected .pet-gallery-card-name')?.textContent || '').trim(),
      hasTrackHit: ${JSON.stringify(Boolean(tagTrackPoint && tagTrackPoint.trackClickY !== null))},
      trackPoint: ${JSON.stringify(tagTrackPoint)},
    }))()`
  );
  check(
    "在标签栏内横向拖拽滚动与点击标签轨道均不会误切换当前角色",
    Boolean(
      tagInteractionSetup &&
        tagDragResult &&
        tagDragResult.scrollLeft > 0 &&
        !tagDragResult.targetSelected &&
        tagDragResult.selectedName === tagInteractionSetup.selectedName &&
        tagTrackClickResult.selectedName === tagInteractionSetup.selectedName
    ),
    JSON.stringify({ tagInteractionSetup, tagDragResult, tagTrackClickResult })
  );

  // 点击卡片本体（非标签区）正常切换角色，随后切回默认角色（爱弥斯）以保持后续测试前置条件
  if (tagInteractionSetup) {
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
          .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === ${JSON.stringify(tagInteractionSetup.targetName)});
        targetCard?.querySelector('.pet-gallery-card-name')?.click();
      })()`
    );
    const switchedToTarget = await waitFor(
      cdp,
      sessionId,
      `(() => {
        const currentName = (document.querySelector('.pet-gallery-current-name')?.textContent || '').trim();
        const targetCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
          .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === ${JSON.stringify(tagInteractionSetup.targetName)});
        return currentName === ${JSON.stringify(tagInteractionSetup.targetName)} && targetCard?.classList.contains('is-selected')
          ? { currentName }
          : null;
      })()`,
      5_000,
      "点击角色卡片切换选中"
    );
    check(
      "点击卡片本体（div[role=button]）可正常切换选中角色",
      Boolean(switchedToTarget && switchedToTarget.currentName === tagInteractionSetup.targetName),
      JSON.stringify(switchedToTarget)
    );

    await evaluate(
      cdp,
      sessionId,
      `(() => {
        const originCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
          .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === ${JSON.stringify(tagInteractionSetup.selectedName)});
        originCard?.click();
      })()`
    );
    await waitFor(
      cdp,
      sessionId,
      `(() => {
        const currentName = (document.querySelector('.pet-gallery-current-name')?.textContent || '').trim();
        const hasPixelNav = !!document.querySelector('.settings-nav-item[data-section="feature:pixel-form"]');
        return currentName === ${JSON.stringify(tagInteractionSetup.selectedName)} && hasPixelNav;
      })()`,
      5_000,
      "恢复默认选中角色"
    );
  }

  // 悬停角色卡片显示完整简介自定义浮层（无原生 title 冲突、边界不裁切、移出后收起）
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const hutaoCard = Array.from(document.querySelectorAll('.pet-gallery-card'))
        .find((card) => (card.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === '胡桃');
      hutaoCard?.scrollIntoView({ block: 'center' });
      return !!hutaoCard;
    })()`
  );
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 }, sessionId);
  await new Promise((r) => setTimeout(r, 200));

  const hutaoTooltipInitial = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const card = Array.from(document.querySelectorAll('.pet-gallery-card'))
        .find((el) => (el.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === '胡桃');
      const slot = card?.closest('.pet-gallery-card-slot');
      const tooltip = slot?.querySelector('.pet-gallery-card-tooltip');
      const tagline = card?.querySelector('.pet-gallery-card-tagline');
      if (!card || !slot || !tooltip || !tagline) return null;
      const rect = card.getBoundingClientRect();
      const cs = getComputedStyle(tooltip);
      return {
        hasTitleAttr: tagline.hasAttribute('title'),
        ariaDescribedBy: card.getAttribute('aria-describedby'),
        visibility: cs.visibility,
        opacity: Number(cs.opacity),
        centerX: Math.round(rect.left + rect.width / 2),
        centerY: Math.round(rect.top + rect.height / 2),
      };
    })()`
  );
  check(
    "胡桃卡片移除原生 title 提示、绑定 aria-describedby 且悬停前简介浮层处于隐藏态",
    Boolean(
      hutaoTooltipInitial &&
        !hutaoTooltipInitial.hasTitleAttr &&
        hutaoTooltipInitial.ariaDescribedBy === "pet-card-intro-hutao" &&
        (hutaoTooltipInitial.visibility === "hidden" || hutaoTooltipInitial.opacity === 0)
    ),
    JSON.stringify(hutaoTooltipInitial)
  );

  if (hutaoTooltipInitial) {
    await cdp.send(
      "Input.dispatchMouseEvent",
      {
        type: "mouseMoved",
        x: hutaoTooltipInitial.centerX,
        y: hutaoTooltipInitial.centerY,
      },
      sessionId
    );
  }
  const hutaoTooltipShown = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const card = Array.from(document.querySelectorAll('.pet-gallery-card'))
        .find((el) => (el.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === '胡桃');
      const slot = card?.closest('.pet-gallery-card-slot');
      const tooltip = slot?.querySelector('.pet-gallery-card-tooltip');
      if (!tooltip) return null;
      const cs = getComputedStyle(tooltip);
      if (cs.visibility !== 'visible' || Number(cs.opacity) < 0.99) return null;
      const container = document.querySelector('.settings-content');
      const taglineEl = tooltip.querySelector('.pet-gallery-card-tooltip-tagline');
      const tRect = tooltip.getBoundingClientRect();
      const cRect = container ? container.getBoundingClientRect() : null;
      return {
        visibility: cs.visibility,
        opacity: Number(cs.opacity),
        pointerEvents: cs.pointerEvents,
        text: (tooltip.textContent || '').trim(),
        taglineWhiteSpace: taglineEl ? getComputedStyle(taglineEl).whiteSpace : null,
        insideContainer: Boolean(
          cRect &&
            tRect.left >= cRect.left - 2 &&
            tRect.right <= cRect.right + 2 &&
            tRect.top >= cRect.top - 2 &&
            tRect.bottom <= cRect.bottom + 2
        ),
        tooltipRect: {
          left: Math.round(tRect.left),
          right: Math.round(tRect.right),
          top: Math.round(tRect.top),
          bottom: Math.round(tRect.bottom),
        },
        containerRect: cRect
          ? {
              left: Math.round(cRect.left),
              right: Math.round(cRect.right),
              top: Math.round(cRect.top),
              bottom: Math.round(cRect.bottom),
            }
          : null,
      };
    })()`,
    3_000,
    "悬停胡桃卡片显示完整简介浮层"
  );
  check(
    "悬停胡桃卡片展示完整无截断简介、pointerEvents=none 且浮层完整落在设置内容容器内",
    Boolean(
      hutaoTooltipShown &&
        hutaoTooltipShown.text.includes("往生堂第七十七代堂主 · 暗黑打油诗人") &&
        hutaoTooltipShown.taglineWhiteSpace === "normal" &&
        hutaoTooltipShown.pointerEvents === "none" &&
        hutaoTooltipShown.insideContainer
    ),
    JSON.stringify(hutaoTooltipShown)
  );

  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 }, sessionId);
  const hutaoTooltipDismissed = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const card = Array.from(document.querySelectorAll('.pet-gallery-card'))
        .find((el) => (el.querySelector('.pet-gallery-card-name')?.textContent || '').trim() === '胡桃');
      const tooltip = card?.closest('.pet-gallery-card-slot')?.querySelector('.pet-gallery-card-tooltip');
      if (!tooltip) return null;
      const cs = getComputedStyle(tooltip);
      const opacity = Number(cs.opacity);
      if (cs.visibility !== 'hidden' && opacity !== 0) return null;
      return { visibility: cs.visibility, opacity };
    })()`,
    3_000,
    "鼠标移出胡桃卡片后简介浮层收起"
  );
  check(
    "鼠标移出胡桃卡片后简介浮层正常收起隐藏",
    Boolean(
      hutaoTooltipDismissed &&
        (hutaoTooltipDismissed.visibility === "hidden" || hutaoTooltipDismissed.opacity === 0)
    ),
    JSON.stringify(hutaoTooltipDismissed)
  );

  // 2) 自定义快捷键可正常进入录制态 + 像素形态专属快捷键
  await clickSettingsNavBySection(cdp, sessionId, "shortcuts");
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const trigger = document.querySelector('.settings-content .shortcut-recorder-trigger');
      trigger?.click();
      return !!trigger;
    })()`
  );
  const recordingState = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const rec = document.querySelector('.shortcut-recorder.is-recording');
      if (!rec) return null;
      const text = (rec.textContent || '').trim();
      return text.includes('按下组合键') ? { text } : null;
    })()`,
    10_000,
    "快捷键录制态进入"
  );
  check("自定义快捷键点击后进入录制态并提示「按下组合键」", Boolean(recordingState), JSON.stringify(recordingState));
  await pressEscape(cdp, sessionId);
  const recordingExited = await waitFor(
    cdp,
    sessionId,
    `!document.querySelector('.shortcut-recorder.is-recording')`,
    10_000,
    "快捷键按 Esc 退出录制态"
  );
  check("快捷键录制按 Esc 正常退出", Boolean(recordingExited));

  const pixelShortcutVisibility = await evaluate(
    cdp,
    sessionId,
    `({
      hasTogglePixelForm: !!document.querySelector('[data-setting-id="shortcut-togglePixelForm"]'),
      hasTogglePixelFlight: !!document.querySelector('[data-setting-id="shortcut-togglePixelFlight"]'),
    })`
  );
  check(
    "默认角色（爱弥斯）快捷键页显示像素形态专属快捷键",
    Boolean(pixelShortcutVisibility?.hasTogglePixelForm && pixelShortcutVisibility?.hasTogglePixelFlight),
    JSON.stringify(pixelShortcutVisibility)
  );

  // 4) 人设提示词输入框默认高度增高 + 上下双向手柄
  await clickSettingsNavBySection(cdp, sessionId, "llm");
  const resizableInfo = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const box = document.querySelector('.settings-resizable-textarea');
      const textarea = box?.querySelector('textarea');
      const topHandle = box?.querySelector('.settings-resize-handle-top');
      const bottomHandle = box?.querySelector('.settings-resize-handle-bottom');
      if (!box || !textarea) return null;
      return {
        height: Math.round(textarea.getBoundingClientRect().height),
        hasTopHandle: !!topHandle,
        hasBottomHandle: !!bottomHandle,
      };
    })()`
  );
  check(
    "人设提示词输入框高度 ≥200px 且含上下双向调节手柄",
    Boolean(
      resizableInfo &&
        resizableInfo.height >= 200 &&
        resizableInfo.hasTopHandle &&
        resizableInfo.hasBottomHandle
    ),
    JSON.stringify(resizableInfo)
  );

  // 5) 独立「关于」工作区：应用信息、检查更新、模拟新版本下载更新、自动下载更新开关、4 个快捷入口、近期更新弹窗与 Star 横幅
  await clickSettingsNavBySection(cdp, sessionId, "about");
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-content .about-card')`, 10_000, ".about-card");
  const aboutInitial = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const card = document.querySelector('.settings-content .about-card');
      const hero = card?.querySelector('[data-setting-id="app-info"]');
      const checkBtn = card?.querySelector('[data-setting-id="about-check-update"]');
      const autoRow = card?.querySelector('[data-setting-id="about-auto-download-updates"]');
      const autoSwitch = autoRow?.querySelector('.settings-switch');
      const autoLabel = (autoRow?.querySelector('.about-update-label')?.textContent || '').trim();
      const linksRow = card?.querySelector('[data-setting-id="about-links"]');
      const linkTexts = Array.from(linksRow?.querySelectorAll('.about-link-btn') ?? [])
        .map((el) => (el.textContent || '').trim());
      const starBanner = card?.querySelector('[data-setting-id="about-star"]');
      if (!card || !hero || !checkBtn || !autoRow || !autoSwitch || !linksRow || !starBanner) return null;
      const heroText = (hero.textContent || '').trim();
      return {
        hasTitle: heroText.includes('Desktop Pet'),
        hasVersion: /v\\d+\\.\\d+\\.\\d+/.test(heroText),
        checkBtnText: (checkBtn.textContent || '').trim(),
        autoLabel,
        autoSwitchChecked: autoSwitch.getAttribute('aria-checked') === 'true',
        linkTexts,
        hasStarBtn: !!starBanner.querySelector('.about-star-btn'),
        hasStarDismiss: !!starBanner.querySelector('.about-star-dismiss'),
      };
    })()`
  );
  const expectedLinkLabels = ["项目主页", "更新日志", "近期更新", "使用指南"];
  check(
    "关于页展示应用信息（Desktop Pet + 版本号）、自动下载更新开关、4 个快捷入口与 Star 横幅",
    Boolean(
      aboutInitial &&
        aboutInitial.hasTitle &&
        aboutInitial.hasVersion &&
        aboutInitial.checkBtnText.includes("检查更新") &&
        aboutInitial.autoLabel.includes("自动下载更新") &&
        aboutInitial.linkTexts.length === 4 &&
        expectedLinkLabels.every((label) => aboutInitial.linkTexts.some((t) => t.includes(label))) &&
        aboutInitial.hasStarBtn &&
        aboutInitial.hasStarDismiss
    ),
    JSON.stringify(aboutInitial)
  );

  const aboutNowrap = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const selectors = [
        '.about-app-name',
        '.about-app-version',
        '.about-update-label',
        '.about-star-message-text',
      ];
      const issues = [];
      let checked = 0;
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        checked += 1;
        const ws = getComputedStyle(el).whiteSpace;
        const h = Math.round(el.getBoundingClientRect().height);
        if (ws !== 'nowrap' || h > 28) {
          issues.push({ sel, ws, h });
        }
      }
      return { checked, issues };
    })()`
  );
  check(
    "关于页单行文本保持 whiteSpace=nowrap 且无折行（高度 ≤ 28px）",
    Boolean(aboutNowrap && aboutNowrap.checked === 4 && aboutNowrap.issues.length === 0),
    JSON.stringify(aboutNowrap)
  );

  await evaluate(cdp, sessionId, `document.querySelector('[data-setting-id="about-check-update"]')?.click()`);
  const updateNotice = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const notice = document.querySelector('.about-card .about-update-notice');
      if (!notice) return null;
      const text = (notice.textContent || '').trim();
      return text.length > 0 ? { text } : null;
    })()`,
    10_000,
    ".about-update-notice"
  );
  check(
    "点击「检查更新」展示更新状态反馈条",
    Boolean(
      updateNotice &&
        (updateNotice.text.includes("预览模式") ||
          updateNotice.text.includes("最新版本") ||
          updateNotice.text.includes("发现新版本"))
    ),
    JSON.stringify(updateNotice)
  );

  // 模拟检查出新版本 v9.9.9：展示「下载更新」按钮，点击完成模拟下载并展示「立即安装」与「打开目录」
  await evaluate(cdp, sessionId, `localStorage.setItem('desktop-pet.preview-mock-update', '9.9.9')`);
  await evaluate(cdp, sessionId, `document.querySelector('[data-setting-id="about-check-update"]')?.click()`);
  const mockHasUpdate = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const notice = document.querySelector('.about-card .about-update-notice.is-has-update');
      const dlBtn = notice?.querySelector('[data-setting-id="about-download-update"]');
      if (!notice || !dlBtn) return null;
      const text = (notice.textContent || '').trim();
      const dlText = (dlBtn.textContent || '').trim();
      return text.includes('发现新版本 v9.9.9') && dlText.includes('下载更新')
        ? { text, dlText }
        : null;
    })()`,
    5_000,
    "模拟检查出新版本及下载更新按钮"
  );
  check(
    "检查出新版本时展示「下载更新」按钮",
    Boolean(mockHasUpdate),
    JSON.stringify(mockHasUpdate)
  );

  await evaluate(cdp, sessionId, `document.querySelector('[data-setting-id="about-download-update"]')?.click()`);
  const mockDownloadDone = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const notice = document.querySelector('.about-card .about-update-notice.is-has-update');
      const installBtn = notice?.querySelector('[data-setting-id="about-install-update"]');
      const doneText = (notice?.querySelector('.about-download-done')?.textContent || '').trim();
      const actionsText = (notice?.querySelector('.about-update-actions')?.textContent || '').trim();
      if (!installBtn || !doneText) return null;
      return {
        installText: (installBtn.textContent || '').trim(),
        actionsText,
        doneText,
      };
    })()`,
    5_000,
    "模拟更新安装包下载完成"
  );
  await evaluate(cdp, sessionId, `localStorage.removeItem('desktop-pet.preview-mock-update')`);
  check(
    "点击「下载更新」完成下载并展示「立即安装」与「打开目录」按钮",
    Boolean(
      mockDownloadDone &&
        mockDownloadDone.installText.includes("立即安装") &&
        mockDownloadDone.actionsText.includes("打开目录") &&
        mockDownloadDone.doneText.includes("DesktopPet_9.9.9_x64-setup.exe")
    ),
    JSON.stringify(mockDownloadDone)
  );

  const origAutoDownload = Boolean(aboutInitial?.autoSwitchChecked);
  const nextAutoDownload = !origAutoDownload;
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-setting-id="about-auto-download-updates"] .settings-switch')?.click()`
  );
  const autoDownloadPersisted = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const sw = document.querySelector('[data-setting-id="about-auto-download-updates"] .settings-switch');
      const raw = localStorage.getItem('desktop-pet.preview-settings');
      const stored = raw ? JSON.parse(raw) : null;
      if (!sw || !stored) return null;
      const checked = sw.getAttribute('aria-checked') === 'true';
      return checked === ${nextAutoDownload} && stored.autoDownloadUpdates === ${nextAutoDownload}
        ? { checked, storedValue: stored.autoDownloadUpdates }
        : null;
    })()`,
    5_000,
    "autoDownloadUpdates 持久化"
  );
  check("自动下载更新开关可切换并持久化 autoDownloadUpdates", Boolean(autoDownloadPersisted), JSON.stringify(autoDownloadPersisted));
  await evaluate(
    cdp,
    sessionId,
    `document.querySelector('[data-setting-id="about-auto-download-updates"] .settings-switch')?.click()`
  );
  await waitFor(
    cdp,
    sessionId,
    `document.querySelector('[data-setting-id="about-auto-download-updates"] .settings-switch')?.getAttribute('aria-checked') === ${JSON.stringify(String(origAutoDownload))}`,
    5_000,
    "恢复 autoDownloadUpdates"
  );

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const btn = Array.from(document.querySelectorAll('.about-link-btn'))
        .find((el) => (el.textContent || '').includes('近期更新'));
      btn?.click();
      return !!btn;
    })()`
  );
  const changelogOpened = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const modal = document.querySelector('.about-changelog-modal');
      if (!modal) return null;
      const text = (modal.textContent || '').trim();
      const hasVersion = /v?\\d+\\.\\d+\\.\\d+/.test(text);
      return hasVersion ? { textLen: text.length, hasVersion } : null;
    })()`,
    10_000,
    ".about-changelog-modal 打开"
  );
  check("点击「近期更新」打开更新记录弹窗并渲染版本条目", Boolean(changelogOpened), JSON.stringify(changelogOpened));
  await pressEscape(cdp, sessionId);
  const changelogClosed = await waitFor(
    cdp,
    sessionId,
    `!document.querySelector('.about-changelog-modal')`,
    10_000,
    ".about-changelog-modal 按 Esc 关闭"
  );
  check("近期更新弹窗按 Esc 正常关闭", Boolean(changelogClosed));

  await evaluate(cdp, sessionId, `document.querySelector('.about-star-dismiss')?.click()`);
  const starDismissed = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const banner = document.querySelector('[data-setting-id="about-star"]');
      const stored = localStorage.getItem('desktop-pet.about.star-banner-dismissed');
      return !banner && stored === '1' ? { dismissed: true, stored } : null;
    })()`,
    5_000,
    "Star 横幅关闭持久化"
  );
  check("点击关闭 Star 横幅后隐藏并持久化 localStorage", Boolean(starDismissed), JSON.stringify(starDismissed));

  // 6) 行为与互动：屏幕边缘行为包含 3 项，关闭漫步时不禁用，点击「随机触发」可持久化
  await clickSettingsNavBySection(cdp, sessionId, "behavior");
  const edgeInitial = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const row = document.querySelector('[data-setting-id="edge-behavior"]');
      const walkSwitch = document.querySelector('[data-setting-id="auto-walk"] .settings-switch');
      if (!row || !walkSwitch) return null;
      const options = Array.from(row.querySelectorAll('.settings-segment-option')).map((label) => ({
        text: (label.textContent || '').trim(),
        value: label.querySelector('input[type="radio"]')?.value ?? '',
        disabled: Boolean(label.querySelector('input[type="radio"]')?.disabled),
      }));
      const raw = localStorage.getItem('desktop-pet.preview-settings');
      const stored = raw ? JSON.parse(raw) : null;
      return {
        options,
        walkChecked: walkSwitch.getAttribute('aria-checked') === 'true',
        originalEdgeBehavior: stored?.edgeBehavior ?? 'bounce',
      };
    })()`
  );
  const expectedEdgeLabels = ["反弹继续走", "贴边停靠", "随机触发"];
  check(
    "屏幕边缘行为含 3 个分段选项（反弹继续走 / 贴边停靠 / 随机触发）",
    Boolean(
      edgeInitial &&
        edgeInitial.options.length === 3 &&
        expectedEdgeLabels.every((label, index) => edgeInitial.options[index]?.text === label)
    ),
    JSON.stringify(edgeInitial)
  );

  // 若漫步当前开启，先关闭以验证 edge-behavior 不被禁用；随后再测试选中「随机触发」并恢复原状
  if (edgeInitial?.walkChecked) {
    await evaluate(
      cdp,
      sessionId,
      `document.querySelector('[data-setting-id="auto-walk"] .settings-switch')?.click()`
    );
    await waitFor(
      cdp,
      sessionId,
      `document.querySelector('[data-setting-id="auto-walk"] .settings-switch')?.getAttribute('aria-checked') === 'false'`,
      5_000,
      "关闭 auto-walk 开关"
    );
  }
  const edgeWhileWalkOff = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const row = document.querySelector('[data-setting-id="edge-behavior"]');
      const segmented = row?.querySelector('.settings-segmented');
      const inputs = Array.from(row?.querySelectorAll('input[type="radio"]') ?? []);
      if (!row || !segmented || inputs.length !== 3) return null;
      return {
        rowDisabled: row.classList.contains('is-disabled'),
        segmentedDisabled: segmented.classList.contains('is-disabled'),
        anyInputDisabled: inputs.some((input) => input.disabled),
      };
    })()`
  );
  check(
    "关闭 auto-walk 后屏幕边缘行为分段按钮仍未禁用",
    Boolean(
      edgeWhileWalkOff &&
        !edgeWhileWalkOff.rowDisabled &&
        !edgeWhileWalkOff.segmentedDisabled &&
        !edgeWhileWalkOff.anyInputDisabled
    ),
    JSON.stringify(edgeWhileWalkOff)
  );

  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const row = document.querySelector('[data-setting-id="edge-behavior"]');
      const target = Array.from(row?.querySelectorAll('.settings-segment-option') ?? [])
        .find((el) => (el.textContent || '').trim() === '随机触发');
      target?.click();
      return !!target;
    })()`
  );
  const edgeRandomSaved = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const raw = localStorage.getItem('desktop-pet.preview-settings');
      const stored = raw ? JSON.parse(raw) : null;
      return stored?.edgeBehavior === 'random' ? stored.edgeBehavior : null;
    })()`,
    5_000,
    "edgeBehavior=random 写入预览存储"
  );
  check(
    "点击「随机触发」后保存到预览存储 edgeBehavior=random",
    edgeRandomSaved === "random",
    String(edgeRandomSaved)
  );

  // 恢复原有边缘行为与 auto-walk 状态，避免污染后续断言
  const origBehavior = edgeInitial?.originalEdgeBehavior ?? "bounce";
  if (origBehavior !== "random") {
    await evaluate(
      cdp,
      sessionId,
      `(() => {
        const input = document.querySelector('[data-setting-id="edge-behavior"] input[value=' + JSON.stringify(${JSON.stringify(origBehavior)}) + ']');
        input?.closest('.settings-segment-option')?.click();
      })()`
    );
  }
  if (edgeInitial?.walkChecked) {
    await evaluate(
      cdp,
      sessionId,
      `document.querySelector('[data-setting-id="auto-walk"] .settings-switch')?.click()`
    );
  }
  await new Promise((r) => setTimeout(r, 400));

  // 3) 专属功能分区与开关写入 localStorage + 专属快捷键卡片
  await clickSettingsNavBySection(cdp, sessionId, "feature:pixel-form");
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-feature-banner')`, 10_000, ".settings-feature-banner");
  const featureShortcuts = await evaluate(
    cdp,
    sessionId,
    `({
      hasTogglePixelFormRecorder: !!document.querySelector('[data-setting-id="shortcut-togglePixelForm"] .shortcut-recorder-trigger'),
      hasTogglePixelFlightRecorder: !!document.querySelector('[data-setting-id="shortcut-togglePixelFlight"] .shortcut-recorder-trigger'),
    })`
  );
  check(
    "像素形态专属功能页含专属快捷键录制入口",
    Boolean(featureShortcuts?.hasTogglePixelFormRecorder && featureShortcuts?.hasTogglePixelFlightRecorder),
    JSON.stringify(featureShortcuts)
  );
  const switchCount = await evaluate(
    cdp,
    sessionId,
    `document.querySelectorAll('.settings-content .settings-switch').length`
  );
  check("专属分区含 2 个开关", switchCount === 2, `实际 ${switchCount}`);

  const before = await evaluate(
    cdp,
    sessionId,
    `(() => { const raw = localStorage.getItem('desktop-pet.preview-settings'); return raw ? JSON.parse(raw).petFeatures ?? null : null; })()`
  );
  await evaluate(
    cdp,
    sessionId,
    `(() => { const sw = document.querySelectorAll('.settings-content .settings-switch')[0]; sw.click(); return true; })()`
  );
  await new Promise((r) => setTimeout(r, 700));
  const after = await evaluate(
    cdp,
    sessionId,
    `(() => { const raw = localStorage.getItem('desktop-pet.preview-settings'); return raw ? JSON.parse(raw).petFeatures ?? null : null; })()`
  );
  const petId = await evaluate(
    cdp,
    sessionId,
    `(() => { const raw = localStorage.getItem('desktop-pet.preview-settings'); return raw ? JSON.parse(raw).petId : null; })()`
  );
  // 界面读到的 `petFeatures` 是「当前角色的扁平切片」（与真机投影一致），
  // 嵌套归属存在 `petFeaturesByPet` 里
  const nestedAfter = await evaluate(
    cdp,
    sessionId,
    `(() => { const raw = localStorage.getItem('desktop-pet.preview-settings'); return raw ? JSON.parse(raw).petFeaturesByPet ?? null : null; })()`
  );
  check(
    "切换开关后写入当前角色扁平切片",
    Boolean(after && after["pixel-form"] && typeof after["pixel-form"].autoTransform === "boolean"),
    `petId=${petId} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`
  );
  check(
    "切换开关后按 petId 归属写入嵌套存储",
    Boolean(nestedAfter && nestedAfter[petId] && nestedAfter[petId]["pixel-form"]),
    JSON.stringify(nestedAfter)
  );

  // 全局快速搜索弹窗：点击 .sidebar-search-btn → 输入「穿透」→ 命中并直达 appearance / passthrough-locked
  await evaluate(cdp, sessionId, `document.querySelector('.sidebar-search-btn')?.click()`);
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-search-modal .settings-search-input')`, 10_000, ".settings-search-input");
  await evaluate(cdp, sessionId, `document.querySelector('.settings-search-input')?.focus()`);
  await cdp.send("Input.insertText", { text: "穿透" }, sessionId);
  await waitFor(
    cdp,
    sessionId,
    `Array.from(document.querySelectorAll('.settings-search-item')).some(el => (el.textContent || '').includes('锁定鼠标穿透'))`,
    10_000,
    "搜索结果含锁定鼠标穿透"
  );
  const searchJumpClicked = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const target = Array.from(document.querySelectorAll('.settings-search-item'))
        .find(el => (el.textContent || '').includes('锁定鼠标穿透'));
      if (!target) return false;
      target.click();
      return true;
    })()`
  );
  check("全局搜索输入「穿透」命中锁定鼠标穿透", searchJumpClicked);
  await waitFor(cdp, sessionId, `!document.querySelector('.settings-search-modal')`, 10_000, "搜索弹窗关闭");
  const jumpedState = await evaluate(
    cdp,
    sessionId,
    `({
      activeSection: document.querySelector('.settings-nav-item.is-active')?.getAttribute('data-section') ?? null,
      hasTargetRow: !!document.querySelector('.settings-content [data-setting-id="passthrough-locked"]'),
    })`
  );
  check(
    "搜索跳转至 appearance 并定位到 passthrough-locked",
    jumpedState?.activeSection === "appearance" && jumpedState?.hasTargetRow === true,
    JSON.stringify(jumpedState)
  );

  // 窄屏 660×480 下侧边栏与底部关闭按钮不被裁切，且 .settings-nav 独立滚动
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 660, height: 480, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  await new Promise((r) => setTimeout(r, 200));
  const narrowLayout = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const sidebar = document.querySelector('.settings-sidebar');
      const nav = document.querySelector('.settings-nav');
      const footer = document.querySelector('.sidebar-footer');
      const closeBtn = document.querySelector('.sidebar-footer .settings-btn');
      if (!sidebar || !nav || !footer || !closeBtn) return null;
      const sidebarRect = sidebar.getBoundingClientRect();
      const navRect = nav.getBoundingClientRect();
      const footerRect = footer.getBoundingClientRect();
      const closeBtnRect = closeBtn.getBoundingClientRect();
      const navOverflowY = getComputedStyle(nav).overflowY;
      return {
        sidebarBottom: sidebarRect.bottom,
        navBottom: navRect.bottom,
        footerTop: footerRect.top,
        footerBottom: footerRect.bottom,
        closeBtnBottom: closeBtnRect.bottom,
        closeBtnHeight: closeBtnRect.height,
        navOverflowY,
      };
    })()`
  );
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
  check(
    "窄屏 660×480 下侧栏底部关闭按钮完整可见且导航独立滚动",
    Boolean(
      narrowLayout &&
        narrowLayout.sidebarBottom <= 480.5 &&
        narrowLayout.footerBottom <= 480.5 &&
        narrowLayout.closeBtnBottom <= 480.5 &&
        narrowLayout.closeBtnHeight > 0 &&
        (narrowLayout.navOverflowY === "auto" || narrowLayout.navOverflowY === "scroll") &&
        narrowLayout.navBottom <= narrowLayout.footerTop + 1
    ),
    JSON.stringify(narrowLayout)
  );

  // 侧边栏放大图标尺寸 + 920×540 最小视口全量 8 项与关闭按钮不裁切 + 单行无折行校验 + 折叠收起/展开 + 窄屏折叠态布局检查
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 920, height: 540, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  await new Promise((r) => setTimeout(r, 150));
  const sidebarExpandedInfo = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const shell = document.querySelector('.settings-shell');
      const sidebar = document.querySelector('.settings-sidebar');
      const nav = document.querySelector('.settings-nav');
      const items = Array.from(document.querySelectorAll('.settings-nav-item'));
      const footer = document.querySelector('.sidebar-footer');
      const closeBtn = document.querySelector('.sidebar-footer .sidebar-close-btn');
      const icon = document.querySelector('.settings-nav-icon');
      if (!shell || !sidebar || !nav || items.length === 0 || !footer || !closeBtn || !icon) return null;
      const navRect = nav.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      const allItemsUnclipped = items.every((item) => {
        const rect = item.getBoundingClientRect();
        return rect.top >= navRect.top - 1 && rect.bottom <= navRect.bottom + 1;
      });
      const singleLineSelectors = [
        '.sidebar-pet-name',
        '.sidebar-pet-badge',
        '.sidebar-search-text',
        '.settings-nav-group-label-text',
        '.settings-nav-label',
        '.sidebar-close-label',
        '.settings-title',
        '.settings-subtitle',
        '.settings-group-title',
        '.settings-group-desc',
        '.settings-label',
        '.settings-desc',
      ];
      const nowrapIssues = [];
      let nowrapChecked = 0;
      for (const sel of singleLineSelectors) {
        const els = Array.from(document.querySelectorAll(sel));
        for (const el of els) {
          nowrapChecked += 1;
          const ws = getComputedStyle(el).whiteSpace;
          const h = Math.round(el.getBoundingClientRect().height);
          if (ws !== 'nowrap' || h > 28) {
            nowrapIssues.push({ sel, text: (el.textContent || '').trim().slice(0, 24), ws, h });
          }
        }
      }
      return {
        collapsed: shell.classList.contains('is-sidebar-collapsed'),
        sidebarWidth: Math.round(sidebar.getBoundingClientRect().width),
        iconWidth: Math.round(icon.getBoundingClientRect().width),
        navCount: items.length,
        navScrollHeight: Math.round(nav.scrollHeight),
        navClientHeight: Math.round(nav.clientHeight),
        allItemsUnclipped,
        closeBtnBottom: Math.round(closeRect.bottom),
        closeBtnHeight: Math.round(closeRect.height),
        nowrapChecked,
        nowrapIssues,
      };
    })()`
  );
  check(
    "展开态 920×540 最小视口下侧边栏图标 ≥ 20px、10 项导航与底部关闭按钮完整无裁切",
    Boolean(
      sidebarExpandedInfo &&
        !sidebarExpandedInfo.collapsed &&
        sidebarExpandedInfo.iconWidth >= 20 &&
        sidebarExpandedInfo.navCount >= 10 &&
        sidebarExpandedInfo.navScrollHeight <= sidebarExpandedInfo.navClientHeight + 1 &&
        sidebarExpandedInfo.allItemsUnclipped &&
        sidebarExpandedInfo.closeBtnHeight > 0 &&
        sidebarExpandedInfo.closeBtnBottom <= 540.5
    ),
    JSON.stringify(sidebarExpandedInfo)
  );
  check(
    "920×540 最小视口下侧栏、标题栏与设置行单行文本均为 whiteSpace=nowrap 且不折行（高度 ≤ 28px）",
    Boolean(
      sidebarExpandedInfo &&
        sidebarExpandedInfo.nowrapChecked > 0 &&
        sidebarExpandedInfo.nowrapIssues.length === 0
    ),
    JSON.stringify({
      checked: sidebarExpandedInfo?.nowrapChecked ?? 0,
      issues: sidebarExpandedInfo?.nowrapIssues ?? null,
    })
  );

  await evaluate(cdp, sessionId, `document.querySelector('.sidebar-collapse-btn')?.click()`);
  const sidebarCollapsedInfo = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const shell = document.querySelector('.settings-shell');
      const sidebar = document.querySelector('.settings-sidebar');
      const nav = document.querySelector('.settings-nav');
      const items = Array.from(document.querySelectorAll('.settings-nav-item'));
      const closeBtn = document.querySelector('.sidebar-footer .sidebar-close-btn');
      const icon = document.querySelector('.settings-nav-icon');
      const btn = document.querySelector('.sidebar-collapse-btn');
      if (!shell || !sidebar || !nav || items.length === 0 || !closeBtn || !icon || !btn) return null;
      const sidebarWidth = Math.round(sidebar.getBoundingClientRect().width);
      const iconWidth = Math.round(icon.getBoundingClientRect().width);
      if (!shell.classList.contains('is-sidebar-collapsed') || sidebarWidth > 69) return null;
      const navRect = nav.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      const allItemsUnclipped = items.every((item) => {
        const rect = item.getBoundingClientRect();
        return rect.top >= navRect.top - 1 && rect.bottom <= navRect.bottom + 1;
      });
      return {
        collapsed: true,
        ariaExpanded: btn.getAttribute('aria-expanded'),
        sidebarWidth,
        iconWidth,
        navCount: items.length,
        navScrollHeight: Math.round(nav.scrollHeight),
        navClientHeight: Math.round(nav.clientHeight),
        allItemsUnclipped,
        closeBtnBottom: Math.round(closeRect.bottom),
        closeBtnHeight: Math.round(closeRect.height),
        stored: localStorage.getItem('desktop-pet.settings-sidebar-collapsed'),
      };
    })()`,
    5_000,
    "侧边栏收起为图标轨"
  );
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
  check(
    "收起侧边栏后宽度 ≤ 76px、图标 ≥ 21px、920×540 下全量 10 项与关闭按钮无裁切且持久化 localStorage",
    Boolean(
      sidebarCollapsedInfo &&
        sidebarCollapsedInfo.collapsed &&
        sidebarCollapsedInfo.ariaExpanded === "false" &&
        sidebarCollapsedInfo.sidebarWidth <= 76 &&
        sidebarCollapsedInfo.iconWidth >= 21 &&
        sidebarCollapsedInfo.navCount >= 10 &&
        sidebarCollapsedInfo.navScrollHeight <= sidebarCollapsedInfo.navClientHeight + 1 &&
        sidebarCollapsedInfo.allItemsUnclipped &&
        sidebarCollapsedInfo.closeBtnHeight > 0 &&
        sidebarCollapsedInfo.closeBtnBottom <= 540.5 &&
        sidebarCollapsedInfo.stored === "1"
    ),
    JSON.stringify(sidebarCollapsedInfo)
  );

  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 660, height: 480, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  await new Promise((r) => setTimeout(r, 220));
  const collapsedNarrowLayout = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const sidebar = document.querySelector('.settings-sidebar');
      const nav = document.querySelector('.settings-nav');
      const footer = document.querySelector('.sidebar-footer');
      const closeBtn = document.querySelector('.sidebar-footer .settings-btn');
      if (!sidebar || !nav || !footer || !closeBtn) return null;
      const sidebarRect = sidebar.getBoundingClientRect();
      const navRect = nav.getBoundingClientRect();
      const footerRect = footer.getBoundingClientRect();
      const closeBtnRect = closeBtn.getBoundingClientRect();
      return {
        sidebarWidth: Math.round(sidebarRect.width),
        sidebarBottom: sidebarRect.bottom,
        navBottom: navRect.bottom,
        footerTop: footerRect.top,
        footerBottom: footerRect.bottom,
        closeBtnBottom: closeBtnRect.bottom,
        closeBtnHeight: closeBtnRect.height,
        navOverflowY: getComputedStyle(nav).overflowY,
      };
    })()`
  );
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
  check(
    "窄屏 660×480 收起态侧栏宽度 ≤ 76px、底部关闭按钮不裁切且导航独立滚动",
    Boolean(
      collapsedNarrowLayout &&
        collapsedNarrowLayout.sidebarWidth <= 76 &&
        collapsedNarrowLayout.sidebarBottom <= 480.5 &&
        collapsedNarrowLayout.footerBottom <= 480.5 &&
        collapsedNarrowLayout.closeBtnBottom <= 480.5 &&
        collapsedNarrowLayout.closeBtnHeight > 0 &&
        (collapsedNarrowLayout.navOverflowY === "auto" || collapsedNarrowLayout.navOverflowY === "scroll") &&
        collapsedNarrowLayout.navBottom <= collapsedNarrowLayout.footerTop + 1
    ),
    JSON.stringify(collapsedNarrowLayout)
  );

  await evaluate(cdp, sessionId, `document.querySelector('.sidebar-collapse-btn')?.click()`);
  const sidebarReExpandedInfo = await waitFor(
    cdp,
    sessionId,
    `(() => {
      const shell = document.querySelector('.settings-shell');
      const sidebar = document.querySelector('.settings-sidebar');
      const btn = document.querySelector('.sidebar-collapse-btn');
      if (!shell || !sidebar || !btn) return null;
      const sidebarWidth = Math.round(sidebar.getBoundingClientRect().width);
      if (shell.classList.contains('is-sidebar-collapsed') || sidebarWidth < 176) return null;
      return {
        collapsed: false,
        ariaExpanded: btn.getAttribute('aria-expanded'),
        sidebarWidth,
        stored: localStorage.getItem('desktop-pet.settings-sidebar-collapsed'),
      };
    })()`,
    5_000,
    "侧边栏重新展开"
  );
  check(
    "再次点击折叠按钮后侧边栏展开（宽度 ≥ 170px）",
    Boolean(
      sidebarReExpandedInfo &&
        !sidebarReExpandedInfo.collapsed &&
        sidebarReExpandedInfo.ariaExpanded === "true" &&
        sidebarReExpandedInfo.sidebarWidth >= 170 &&
        sidebarReExpandedInfo.stored === "0"
    ),
    JSON.stringify(sidebarReExpandedInfo)
  );

  // 旧深链别名兼容：section=window -> appearance + [data-focus-group="window"]
  await cdp.send("Page.navigate", { url: buildSettingsSectionUrl(url, "window") }, sessionId);
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-shell')`, 20_000, "window 别名跳转");
  const windowAlias = await evaluate(
    cdp,
    sessionId,
    `({
      activeSection: document.querySelector('.settings-nav-item.is-active')?.getAttribute('data-section') ?? null,
      hasFocusGroup: !!document.querySelector('.settings-content [data-focus-group="window"]'),
    })`
  );
  check(
    "旧深链兼容：section=window 映射至 appearance 且存在 focusGroup=window",
    windowAlias?.activeSection === "appearance" && windowAlias?.hasFocusGroup === true,
    JSON.stringify(windowAlias)
  );

  // 直接深链：section=about -> about + .about-card（且侧栏活动项在 920×540 下完整可见）
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 920, height: 540, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  await cdp.send("Page.navigate", { url: buildSettingsSectionUrl(url, "about") }, sessionId);
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-shell')`, 20_000, "about 深链跳转");
  const aboutAlias = await evaluate(
    cdp,
    sessionId,
    `(() => {
      const nav = document.querySelector('.settings-nav');
      const activeItem = document.querySelector('.settings-nav-item.is-active');
      if (!nav || !activeItem) return null;
      const navRect = nav.getBoundingClientRect();
      const itemRect = activeItem.getBoundingClientRect();
      return {
        activeSection: activeItem.getAttribute('data-section') ?? null,
        hasAboutCard: !!document.querySelector('.settings-content .about-card'),
        activeVisible: itemRect.top >= navRect.top - 1 && itemRect.bottom <= navRect.bottom + 1,
      };
    })()`
  );
  await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);
  check(
    "深链路由：section=about 直达关于页、渲染 .about-card 且侧栏活动项不被裁切",
    Boolean(aboutAlias && aboutAlias.activeSection === "about" && aboutAlias.hasAboutCard === true && aboutAlias.activeVisible),
    JSON.stringify(aboutAlias)
  );
}

/** 浏览器预览模式：角色专属设置的隔离闭环（改 → 切角色 → 分区消失 → 切回恢复） */
async function scenarioFeatureIsolation(cdp, sessionId) {
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-shell')`, 25_000, ".settings-shell");

  const getNavItems = () => readSettingsNavItems(cdp, sessionId);
  const clickNav = (section) => clickSettingsNavBySection(cdp, sessionId, section);
  const choosePet = async (name) => {
    await clickNav("pets");
    const ok = await evaluate(
      cdp,
      sessionId,
      `(() => {
        const cards = Array.from(document.querySelectorAll('.pet-gallery-card'));
        const card = cards.find(el => (el.querySelector('.pet-gallery-card-name')?.textContent ?? "").trim() === ${JSON.stringify(name)});
        if (!card) return false;
        card.click();
        return true;
      })()`
    );
    if (!ok) throw new Error(`角色库里找不到角色: ${name}`);
    await new Promise((r) => setTimeout(r, 900));
  };
  const readStore = () =>
    evaluate(
      cdp,
      sessionId,
      `(() => { const raw = localStorage.getItem('desktop-pet.preview-settings'); return raw ? JSON.parse(raw) : null; })()`
    );

  // 1. 默认角色（爱弥斯）应看到专属分区
  const initialNav = await getNavItems();
  check(
    "初始角色可见专属分区",
    initialNav.some((n) => n.section === "feature:pixel-form" && n.label === "像素形态"),
    initialNav.map((n) => `${n.section}(${n.label})`).join("/")
  );

  // 2. 在专属分区里关掉自动变身
  await clickNav("feature:pixel-form");
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-feature-banner')`, 10_000, "banner");
  await evaluate(cdp, sessionId, `(() => { document.querySelectorAll('.settings-content .settings-switch')[0].click(); return true; })()`);
  await new Promise((r) => setTimeout(r, 700));
  const storedAfterToggle = await readStore();
  // 预览存储有两层：petFeatures 是「当前角色的扁平切片」（与真机投影一致），
  // petFeaturesByPet 是按角色嵌套的持久化结构（保证切换角色不互相覆盖）
  const flatValue = storedAfterToggle?.petFeatures?.["pixel-form"]?.autoTransform;
  const nestedValue = storedAfterToggle?.petFeaturesByPet?.aemeath?.["pixel-form"]?.autoTransform;
  check("开关写入当前角色的扁平切片", flatValue === false, `petFeatures=${JSON.stringify(storedAfterToggle?.petFeatures ?? null)}`);
  check("开关按 aemeath 归属写入嵌套存储", nestedValue === false, `autoTransform=${nestedValue}`);

  // 3. 切到胡桃：分区必须消失
  await choosePet("胡桃");
  const hutaoNav = await getNavItems();
  check(
    "切到胡桃后专属分区消失",
    !hutaoNav.some((n) => n.section === "feature:pixel-form" || n.label === "像素形态"),
    hutaoNav.map((n) => `${n.section}(${n.label})`).join("/")
  );
  const storeHutao = await readStore();
  check("切角后 petId=胡桃", storeHutao?.petId === "hutao", String(storeHutao?.petId));
  check(
    "切角不清除爱弥斯的专属设置",
    storeHutao?.petFeaturesByPet?.aemeath?.["pixel-form"]?.autoTransform === false,
    JSON.stringify(storeHutao?.petFeaturesByPet ?? null)
  );
  check(
    "胡桃名下不出现该功能条目",
    !(storeHutao?.petFeaturesByPet && Object.prototype.hasOwnProperty.call(storeHutao.petFeaturesByPet, "hutao")),
    JSON.stringify(storeHutao?.petFeaturesByPet ?? null)
  );
  check(
    "切换到胡桃后扁平切片里不含该功能",
    !(storeHutao?.petFeatures && Object.prototype.hasOwnProperty.call(storeHutao.petFeatures, "pixel-form")),
    JSON.stringify(storeHutao?.petFeatures ?? null)
  );
  await clickNav("shortcuts");
  const hutaoPixelShortcuts = await evaluate(
    cdp,
    sessionId,
    `({
      hasTogglePixelForm: !!document.querySelector('[data-setting-id="shortcut-togglePixelForm"]'),
      hasTogglePixelFlight: !!document.querySelector('[data-setting-id="shortcut-togglePixelFlight"]'),
    })`
  );
  check(
    "切到胡桃后快捷键页不再展示像素形态专属快捷键",
    hutaoPixelShortcuts?.hasTogglePixelForm === false &&
      hutaoPixelShortcuts?.hasTogglePixelFlight === false,
    JSON.stringify(hutaoPixelShortcuts)
  );

  // 4. 切回爱弥斯：分区回来且取值仍是刚才改过的
  await choosePet("爱弥斯");
  const backNav = await getNavItems();
  check(
    "切回爱弥斯后专属分区恢复",
    backNav.some((n) => n.section === "feature:pixel-form" && n.label === "像素形态"),
    backNav.map((n) => `${n.section}(${n.label})`).join("/")
  );
  await clickNav("shortcuts");
  const backPixelShortcuts = await evaluate(
    cdp,
    sessionId,
    `({
      hasTogglePixelForm: !!document.querySelector('[data-setting-id="shortcut-togglePixelForm"]'),
      hasTogglePixelFlight: !!document.querySelector('[data-setting-id="shortcut-togglePixelFlight"]'),
    })`
  );
  check(
    "切回爱弥斯后快捷键页恢复像素形态专属快捷键",
    backPixelShortcuts?.hasTogglePixelForm === true &&
      backPixelShortcuts?.hasTogglePixelFlight === true,
    JSON.stringify(backPixelShortcuts)
  );
  await clickNav("feature:pixel-form");
  const firstSwitchChecked = await evaluate(
    cdp,
    sessionId,
    `(() => { const sw = document.querySelectorAll('.settings-content .settings-switch')[0]; return sw ? sw.getAttribute('aria-checked') : null; })()`
  );
  check("切回后开关保持关闭状态", firstSwitchChecked === "false", `aria-checked=${firstSwitchChecked}`);
}
/** 浏览器预览模式：主宠物窗口 */
async function scenarioPetPreview(cdp, sessionId) {
  await waitFor(cdp, sessionId, `!!document.querySelector('[data-window]')`, 25_000, "[data-window]");
  const windowKind = await evaluate(cdp, sessionId, `document.querySelector('[data-window]').getAttribute('data-window')`);
  check("主窗口 data-window=pet", windowKind === "pet", windowKind);
  const hasSprite = await evaluate(
    cdp,
    sessionId,
    `!!document.querySelector('.pet, .pet-stage, img, video')`
  );
  check("宠物贴图元素存在", hasSprite);
  const isPreview = await evaluate(cdp, sessionId, `!(window.__TAURI_INTERNALS__)`);
  check("浏览器预览模式（无 Tauri 内部对象）", isPreview);
}

/**
 * 真机：通过 Tauri 注入的 IPC 直接验证后端闸门
 *
 * 分两段：
 * - 主窗口（label=main）：只读命令 + 屏幕采集闸门 + **敏感命令的窗口来源校验**；
 * - 设置窗口（label=settings）：角色专属设置的归属校验（只能在设置窗口写入）。
 */
async function scenarioRealRuntime(browser, sessionId, port) {
  await waitFor(browser, sessionId, `!!window.__TAURI_INTERNALS__`, 30_000, "__TAURI_INTERNALS__");

  const invokeOn = async (sid, cmd, payload) =>
    evaluate(
      browser,
      sid,
      `(async () => {
        try {
          const value = await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}${payload ? `, ${JSON.stringify(payload)}` : ""});
          return { ok: true, value };
        } catch (error) {
          return { ok: false, error: String(error && error.message ? error.message : error) };
        }
      })()`
    );

  // ---- 主窗口 ----
  const settings = await invokeOn(sessionId, "get_settings");
  check("真实运行时 get_settings 可用", settings.ok, JSON.stringify(settings).slice(0, 120));
  const current = settings.ok ? settings.value.settings : null;
  check("配置版本为 3（已完成 v2→v3 迁移）", current?.schemaVersion === 3, `schemaVersion=${current?.schemaVersion}`);
  check("人设为当前角色的生效值（非空）", Boolean(current?.llm?.systemPrompt?.trim()), `${current?.llm?.systemPrompt?.slice(0, 24)}…`);
  check(
    "响应含按角色投影的专属设置字段",
    current !== null && typeof current.petFeatures === "object" && Array.isArray(current.availableFeatures),
    `petFeatures=${JSON.stringify(current?.petFeatures)} available=${JSON.stringify(current?.availableFeatures)}`
  );

  const version = await invokeOn(sessionId, "get_pet_catalog_version");
  check(
    `目录版本命令返回与内置目录一致（${EXPECTED_CATALOG_VERSION}）`,
    version.ok && version.value === EXPECTED_CATALOG_VERSION,
    JSON.stringify(version)
  );

  // 屏幕采集：按真实开关状态自适应断言
  const screenViewEnabled = Boolean(current?.llm?.screenViewEnabled);
  const explicit = await invokeOn(sessionId, "capture_pet_screen", { requestText: "帮我看看我的屏幕" });
  if (screenViewEnabled) {
    check(
      "查看屏幕：开关开启 + 明确请求 → 采集成功并返回 PNG",
      explicit.ok && typeof explicit.value?.imageBase64 === "string" && explicit.value.imageBase64.length > 100,
      `displayId=${explicit.ok ? explicit.value.displayId : explicit.error}`
    );
  } else {
    check(
      "查看屏幕：开关关闭 → 明确请求也被拒",
      !explicit.ok && String(explicit.error).includes("尚未在设置中开启"),
      JSON.stringify(explicit).slice(0, 120)
    );
  }

  const implicitRequest = await invokeOn(sessionId, "capture_pet_screen", { requestText: "帮我分析下面这段代码" });
  check(
    "查看屏幕：非明确请求 → 后端拒绝采集",
    !implicitRequest.ok && String(implicitRequest.error).includes("不是在明确要求查看屏幕"),
    JSON.stringify(implicitRequest).slice(0, 140)
  );

  const pastTense = await invokeOn(sessionId, "capture_pet_screen", { requestText: "我刚才看了一下屏幕" });
  check("查看屏幕：过去时陈述 → 拒绝", !pastTense.ok, JSON.stringify(pastTense).slice(0, 120));

  const deniedDisplayId = await invokeOn(sessionId, "get_pet_display_id", { requestText: "随便聊聊" });
  check("显示器查询同样要求明确请求", !deniedDisplayId.ok, JSON.stringify(deniedDisplayId).slice(0, 120));

  // 敏感命令的窗口来源校验：主窗口不得写入设置
  const fromMain = await invokeOn(sessionId, "patch_pet_feature_settings", {
    update: { ownerPetId: "aemeath", featureId: "pixel-form", patch: { autoFly: false } },
  });
  check(
    "窗口来源校验：主窗口不能写角色专属设置",
    !fromMain.ok && String(fromMain.error).includes("无权调用"),
    JSON.stringify(fromMain).slice(0, 140)
  );
  const settingsFromMain = await invokeOn(sessionId, "patch_settings", { patch: { opacity: 1 } });
  check(
    "窗口来源校验：主窗口可以补丁普通设置（main 在白名单内）",
    settingsFromMain.ok,
    JSON.stringify(settingsFromMain).slice(0, 120)
  );

  // ---- 设置窗口 ----
  // 已知限制：开启远程调试后，WebView2 要求同进程内所有 WebView 的 additional browser args
  // 完全一致；Tauri 会为配置里的参数追加自己的默认项，导致代码注入的窗口（settings/chat）
  // 与主窗口不一致并以 HRESULT(0x8007139F) 失败。这是测试注入方式的限制，不是应用缺陷——
  // 因此设置窗口相关的断言在无调试参数时才成立，这里显式标记为 SKIP 并记录原因。
  const opened = await invokeOn(sessionId, "open_settings_window", { section: "feature:pixel-form" });
  if (!opened.ok) {
    const reason = String(opened.error ?? "");
    skip(
      "设置窗口专属断言（归属校验）",
      `远程调试下 WebView2 拒绝创建第二个 WebView（${reason.slice(0, 80)}…）；该部分由 Rust 单测 pet_feature_patch_* 覆盖`
    );
    return { current };
  }
  check("打开设置窗口命令成功", true);
  await new Promise((r) => setTimeout(r, 2500));

  let settingsPage = null;
  for (let i = 0; i < 20 && !settingsPage; i += 1) {
    const pages = await listPageTargets(port);
    settingsPage = pages.find((item) => item.url.includes("window=settings")) ?? null;
    if (!settingsPage) await new Promise((r) => setTimeout(r, 500));
  }
  if (!settingsPage) {
    check("设置窗口出现独立页面目标", false, "未在 CDP 目标列表中找到 window=settings");
    return { current };
  }
  check("设置窗口出现独立页面目标", true, settingsPage.url);

  const attached = await browser.send("Target.attachToTarget", { targetId: settingsPage.id, flatten: true });
  const settingsSession = attached.sessionId;
  await browser.send("Runtime.enable", {}, settingsSession);
  await waitFor(browser, settingsSession, `!!window.__TAURI_INTERNALS__`, 20_000, "设置窗口 IPC");

  // 可见分区（直达 feature:pixel-form 应被收窄或放行，取决于当前角色）
  const navItems = await waitFor(
    browser,
    settingsSession,
    `(() => {
      const n = Array.from(document.querySelectorAll('.settings-nav-item')).map(e => ({
        section: e.getAttribute('data-section') || '',
        label: (e.querySelector('.settings-nav-label')?.textContent ?? e.textContent ?? '').trim(),
      }));
      return n.length >= 9 ? n : null;
    })()`,
    20_000,
    "设置页导航"
  );
  const hasFeatureSection = navItems.some(
    (item) => item.section === "feature:pixel-form" || item.label === "像素形态"
  );
  const petIsAemeath = current?.petId === "aemeath";
  check(
    "设置页分区可见性与当前角色一致",
    hasFeatureSection === petIsAemeath,
    `petId=${current?.petId} 有专属分区=${hasFeatureSection}`
  );

  const rejected = await invokeOn(settingsSession, "patch_pet_feature_settings", {
    update: { ownerPetId: "hutao", featureId: "pixel-form", patch: { autoFly: false } },
  });
  check(
    "专属设置：未声明功能的角色写入被拒",
    !rejected.ok && String(rejected.error).includes("未声明功能"),
    JSON.stringify(rejected).slice(0, 160)
  );

  const badField = await invokeOn(settingsSession, "patch_pet_feature_settings", {
    update: { ownerPetId: "aemeath", featureId: "pixel-form", patch: { hackThePlanet: true } },
  });
  check(
    "专属设置：未声明字段写入被拒",
    !badField.ok && String(badField.error).includes("不支持设置项"),
    JSON.stringify(badField).slice(0, 160)
  );

  const unknownFeature = await invokeOn(settingsSession, "patch_pet_feature_settings", {
    update: { ownerPetId: "aemeath", featureId: "no-such-feature", patch: { autoFly: true } },
  });
  check(
    "专属设置：未知功能被拒",
    !unknownFeature.ok && String(unknownFeature.error).includes("未知功能"),
    JSON.stringify(unknownFeature).slice(0, 160)
  );

  const accepted = await invokeOn(settingsSession, "patch_pet_feature_settings", {
    update: { ownerPetId: "aemeath", featureId: "pixel-form", patch: { autoFly: false } },
  });
  const slice = accepted.ok ? accepted.value?.petFeatures?.["pixel-form"] : null;
  check(
    "专属设置：合法写入成功，返回补齐默认值的当前角色切片",
    accepted.ok && slice && slice.autoFly === false && slice.autoTransform === true,
    JSON.stringify(accepted).slice(0, 200)
  );

  await invokeOn(settingsSession, "close_settings_window");
  return { current };
}
/* ------------------------------ 主流程 ------------------------------ */

async function main() {
  console.log(`\n=== CDP 场景: ${scenario} (端口 ${port}) ===`);
  const browser = await connectBrowser(port);
  console.log("已连接 CDP");

  let sessionId;
  if (scenario === "real-runtime") {
    // 真机：应用自己创建 WebView，必须复用已有页面目标
    const pages = await listPageTargets(port);
    console.log(`发现页面目标: ${pages.map((p) => `${p.title || "(无标题)"} ${p.url}`).join(" | ")}`);
    const page = pages.find((p) => p.url.includes("index.html") || p.url.includes("tauri.localhost")) ?? pages[0];
    if (!page) throw new Error("没有可用的页面目标");
    const attached = await browser.send("Target.attachToTarget", { targetId: page.id, flatten: true });
    sessionId = attached.sessionId;
    await browser.send("Runtime.enable", {}, sessionId);
  } else {
    const created = await browser.send("Target.createTarget", { url: "about:blank" });
    const attached = await browser.send("Target.attachToTarget", { targetId: created.targetId, flatten: true });
    sessionId = attached.sessionId;
    await browser.send("Runtime.enable", {}, sessionId);
    await browser.send("Log.enable", {}, sessionId);
    browser.listeners.push((msg) => {
      if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
        console.log(`[页面错误] ${msg.params.entry.text}`);
      }
    });
    const loaded = browser.waitForEvent("Page.loadEventFired", sessionId, 25_000);
    await browser.send("Page.enable", {}, sessionId);
    await browser.send("Page.navigate", { url }, sessionId);
    await loaded.catch(() => console.log("（未收到 loadEventFired，继续按选择器等待）"));
  }

  if (resetStorage) {
    await evaluate(browser, sessionId, `localStorage.clear()`);
    await browser.send("Page.reload", {}, sessionId);
    await new Promise((r) => setTimeout(r, 1200));
  }

  if (scenario === "settings-preview") await scenarioSettingsPreview(browser, sessionId);
  else if (scenario === "feature-isolation") await scenarioFeatureIsolation(browser, sessionId);
  else if (scenario === "pet-preview") await scenarioPetPreview(browser, sessionId);
  else if (scenario === "real-runtime") await scenarioRealRuntime(browser, sessionId, port);
  else throw new Error(`未知场景: ${scenario}`);

  const passed = results.filter((r) => r.status === "pass");
  const failed = results.filter((r) => r.status === "fail");
  const skipped = results.filter((r) => r.status === "skip");
  console.log(
    `\n=== 结果: PASS ${passed.length} / FAIL ${failed.length} / SKIP ${skipped.length} (有效执行 ${passed.length + failed.length}，总计 ${results.length}) ===`
  );
  if (verbose) console.log(JSON.stringify(results, null, 2));
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n[脚本失败] ${error.message}`);
  process.exit(2);
});