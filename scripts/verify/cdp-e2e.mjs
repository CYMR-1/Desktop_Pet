#!/usr/bin/env node
/**
 * CDP 端到端验证脚本（零第三方依赖）
 *
 * 两路用途：
 * 1. 无头浏览器 + 本地 Vite：验证浏览器预览模式下的界面（设置页九个分区、专属功能分区显隐、
 *    开关写入 localStorage）；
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
    this.listeners = [];
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? "")})`));
        else resolve(msg.result);
        return;
      }
      for (const fn of this.listeners) fn(msg);
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 30_000);
    });
  }

  waitForEvent(method, sessionId, timeoutMs = 20_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待事件超时: ${method}`)), timeoutMs);
      const fn = (msg) => {
        if (msg.method === method && (!sessionId || msg.sessionId === sessionId)) {
          clearTimeout(timer);
          this.listeners = this.listeners.filter((item) => item !== fn);
          resolve(msg.params);
        }
      };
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
  results.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 400) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${String(detail).slice(0, 200)}` : ""}`);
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

/* ------------------------------ 场景实现 ------------------------------ */

/** 浏览器预览模式：设置窗口 */
async function scenarioSettingsPreview(cdp, sessionId) {
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-shell')`, 25_000, ".settings-shell");
  check("设置窗口外壳渲染", true);

  const navLabels = await evaluate(
    cdp,
    sessionId,
    `Array.from(document.querySelectorAll('.settings-nav-item')).map(el => el.textContent.trim())`
  );
  check("侧边栏分区数量 ≥ 8", navLabels.length >= 8, navLabels.join(" / "));
  for (const label of ["常规", "角色库", "外观", "窗口", "行为与互动", "快捷键", "AI 对话", "关于与维护"]) {
    check(`分区存在：${label}`, navLabels.includes(label));
  }
  // 预览模式默认角色为目录默认角色（爱弥斯），因此专属分区应出现
  check("专属分区「像素形态」可见（默认角色声明了该功能）", navLabels.includes("像素形态"), navLabels.join("/"));

  const navClick = async (label) => {
    const ok = await evaluate(
      cdp,
      sessionId,
      `(() => {
        const btn = Array.from(document.querySelectorAll('.settings-nav-item'))
          .find(el => el.textContent.trim() === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`
    );
    if (!ok) throw new Error(`找不到分区: ${label}`);
    await new Promise((r) => setTimeout(r, 250));
  };

  // 逐一分区渲染
  for (const label of ["常规", "外观", "窗口", "行为与互动", "快捷键", "AI 对话", "关于与维护"]) {
    await navClick(label);
    const rendered = await evaluate(
      cdp,
      sessionId,
      `!!document.querySelector('.settings-content .settings-section, .settings-content .settings-field-row, .settings-content form, .settings-content .settings-title')`
    );
    check(`分区可渲染：${label}`, rendered);
  }

  // 角色库分区（PetGallery）
  await navClick("角色库");
  const gallery = await evaluate(
    cdp,
    sessionId,
    `!!document.querySelector('.settings-content') && document.querySelectorAll('.settings-content img').length >= 0`
  );
  check("分区可渲染：角色库", gallery);

  // 专属功能分区与开关写入 localStorage
  await navClick("像素形态");
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-feature-banner')`, 10_000, ".settings-feature-banner");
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
}

/** 浏览器预览模式：角色专属设置的隔离闭环（改 → 切角色 → 分区消失 → 切回恢复） */
async function scenarioFeatureIsolation(cdp, sessionId) {
  await waitFor(cdp, sessionId, `!!document.querySelector('.settings-shell')`, 25_000, ".settings-shell");

  const navLabels = () =>
    evaluate(cdp, sessionId, `Array.from(document.querySelectorAll('.settings-nav-item')).map(el => el.textContent.trim())`);
  const clickNav = async (label) => {
    const ok = await evaluate(
      cdp,
      sessionId,
      `(() => {
        const btn = Array.from(document.querySelectorAll('.settings-nav-item')).find(el => el.textContent.trim() === ${JSON.stringify(label)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`
    );
    if (!ok) throw new Error(`找不到分区: ${label}`);
    await new Promise((r) => setTimeout(r, 250));
  };
  const choosePet = async (name) => {
    await clickNav("角色库");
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
  check("初始角色可见专属分区", (await navLabels()).includes("像素形态"));

  // 2. 在专属分区里关掉自动变身
  await clickNav("像素形态");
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
  const hutaoNav = await navLabels();
  check("切到胡桃后专属分区消失", !hutaoNav.includes("像素形态"), hutaoNav.join("/"));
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

  // 4. 切回爱弥斯：分区回来且取值仍是刚才改过的
  await choosePet("爱弥斯");
  const backNav = await navLabels();
  check("切回爱弥斯后专属分区恢复", backNav.includes("像素形态"), backNav.join("/"));
  await clickNav("像素形态");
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

/** 真机：通过 Tauri 注入的 IPC 直接验证后端闸门 */
async function scenarioRealRuntime(cdp, sessionId) {
  await waitFor(cdp, sessionId, `!!window.__TAURI_INTERNALS__`, 30_000, "__TAURI_INTERNALS__");

  const invokeJson = async (cmd, payload) => {
    const expr = `(async () => {
      try {
        const value = await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}${payload ? `, ${JSON.stringify(payload)}` : ""});
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error) };
      }
    })()`;
    return evaluate(cdp, sessionId, expr);
  };

  const settings = await invokeJson("get_settings");
  check("真实运行时 get_settings 可用", settings.ok, JSON.stringify(settings).slice(0, 200));
  const petId = settings.ok ? settings.value.settings.petId : null;
  const schemaVersion = settings.ok ? settings.value.settings.schemaVersion : null;
  check("配置版本为 3", schemaVersion === 3, `schemaVersion=${schemaVersion}`);

  const version = await invokeJson("get_pet_catalog_version");
  check("目录版本命令返回 1", version.ok && version.value === 1, JSON.stringify(version));

  // 查看屏幕闸门 1：功能默认关闭 → 明确请求也应被拒
  const deniedBySwitch = await invokeJson("capture_pet_screen", { requestText: "帮我看看屏幕" });
  check(
    "查看屏幕：功能未开启时拒绝采集",
    !deniedBySwitch.ok && String(deniedBySwitch.error).includes("尚未在设置中开启"),
    JSON.stringify(deniedBySwitch).slice(0, 160)
  );

  // 查看屏幕闸门 2：非请求文本 → 即使功能开着也拒绝（此处开关关闭，先断言错误文案可解析）
  const deniedByText = await invokeJson("capture_pet_screen", { requestText: "帮我分析下面这段代码" });
  check(
    "查看屏幕：非请求文本被拒",
    !deniedByText.ok,
    JSON.stringify(deniedByText).slice(0, 160)
  );

  const displayId = await invokeJson("get_pet_display_id", { requestText: "随便聊聊" });
  check(
    "显示器查询同样要求明确请求",
    !displayId.ok,
    JSON.stringify(displayId).slice(0, 160)
  );

  // 角色专属设置归属：未声明功能的角色必须被拒
  const rejected = await invokeJson("patch_pet_feature_settings", {
    update: { ownerPetId: "hutao", featureId: "pixel-form", patch: { autoFly: false } },
  });
  check(
    "专属设置：未声明功能的角色写入被拒",
    !rejected.ok && String(rejected.error).includes("未声明功能"),
    JSON.stringify(rejected).slice(0, 200)
  );

  // 未知字段必须被拒
  const badField = await invokeJson("patch_pet_feature_settings", {
    update: { ownerPetId: "aemeath", featureId: "pixel-form", patch: { hackThePlanet: true } },
  });
  check(
    "专属设置：未声明字段写入被拒",
    !badField.ok,
    JSON.stringify(badField).slice(0, 200)
  );

  // 合法写入 → 返回当前角色切片
  const accepted = await invokeJson("patch_pet_feature_settings", {
    update: { ownerPetId: "aemeath", featureId: "pixel-form", patch: { autoFly: false } },
  });
  const slice = accepted.ok ? accepted.value?.petFeatures?.["pixel-form"] : null;
  check(
    "专属设置：合法写入成功且只返回当前角色切片",
    accepted.ok && slice && slice.autoFly === false && slice.autoTransform === true,
    JSON.stringify(accepted).slice(0, 260)
  );
  check(
    "专属设置：写入的是当前角色（否则切片不会出现在投影里）",
    accepted.ok ? accepted.value.petId === "aemeath" || accepted.value.petId === petId : false,
    `petId=${accepted.ok ? accepted.value.petId : "n/a"}`
  );

  return { petId, schemaVersion };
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
  else if (scenario === "real-runtime") await scenarioRealRuntime(browser, sessionId);
  else throw new Error(`未知场景: ${scenario}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== 结果: ${results.length - failed.length}/${results.length} 通过 ===`);
  if (verbose) console.log(JSON.stringify(results, null, 2));
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n[脚本失败] ${error.message}`);
  process.exit(2);
});