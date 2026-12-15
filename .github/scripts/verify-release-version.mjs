#!/usr/bin/env node
/**
 * 校验发版标签与全部版本号同步点是否一致（零第三方依赖）。
 * 用法：node .github/scripts/verify-release-version.mjs <tag>
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..", "..");

/** 读取仓库内 UTF-8 文本文件 */
function readRepoText(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

/** 提取 Cargo.toml 中 [package] 段的 version 字段（逐行扫描避免依赖非标准正则锚点） */
function readCargoPackageVersion(tomlText) {
  let inPackageSection = false;
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[")) {
      if (inPackageSection) {
        break;
      }
      if (line === "[package]") {
        inPackageSection = true;
      }
      continue;
    }
    if (inPackageSection) {
      const verMatch = /^version\s*=\s*"([^"]+)"/.exec(line);
      if (verMatch) {
        return verMatch[1];
      }
    }
  }
  return null;
}

/** 提取 Cargo.lock 中 name = "desktop-pet" 对应包的 version 字段 */
function readCargoLockVersion(lockText) {
  const blocks = lockText.split(/\[\[package\]\]/);
  for (const block of blocks) {
    if (/^name\s*=\s*"desktop-pet"/m.test(block)) {
      const verMatch = /^version\s*=\s*"([^"]+)"/m.exec(block);
      return verMatch ? verMatch[1] : null;
    }
  }
  return null;
}

function main() {
  const rawTag = (process.argv[2] ?? "").trim();
  if (!rawTag) {
    console.error("用法：node .github/scripts/verify-release-version.mjs <tag>");
    process.exit(1);
  }
  const expected = rawTag.replace(/^v/, "");
  if (!expected) {
    console.error(`发布标签无效：${rawTag}`);
    process.exit(1);
  }

  const pkgJson = JSON.parse(readRepoText("package.json"));
  const pkgLock = JSON.parse(readRepoText("package-lock.json"));
  const tauriConf = JSON.parse(readRepoText("src-tauri/tauri.conf.json"));
  const cargoToml = readRepoText("src-tauri/Cargo.toml");
  const cargoLock = readRepoText("src-tauri/Cargo.lock");
  const windowControllerTs = readRepoText("src/core/windowController.ts");
  const settingsSaveEngineTs = readRepoText(
    "src/components/settings/store/settingsSaveEngine.ts"
  );

  const previewConstMatch = /const\s+PREVIEW_APP_VERSION\s*=\s*"([^"]+)"/.exec(
    windowControllerTs
  );
  const saveEngineDefaultMatch = /options\.defaultAppVersion\s*\?\?\s*"([^"]+)"/.exec(
    settingsSaveEngineTs
  );

  const checks = [
    { label: "package.json (.version)", actual: pkgJson?.version ?? null },
    { label: "package-lock.json (.version)", actual: pkgLock?.version ?? null },
    {
      label: 'package-lock.json (.packages[""].version)',
      actual: pkgLock?.packages?.[""]?.version ?? null,
    },
    { label: "src-tauri/tauri.conf.json (.version)", actual: tauriConf?.version ?? null },
    { label: "src-tauri/Cargo.toml ([package].version)", actual: readCargoPackageVersion(cargoToml) },
    {
      label: 'src-tauri/Cargo.lock (desktop-pet.version)',
      actual: readCargoLockVersion(cargoLock),
    },
    {
      label: "src/core/windowController.ts (PREVIEW_APP_VERSION)",
      actual: previewConstMatch ? previewConstMatch[1] : null,
    },
    {
      label: "src/components/settings/store/settingsSaveEngine.ts (defaultAppVersion)",
      actual: saveEngineDefaultMatch ? saveEngineDefaultMatch[1] : null,
    },
  ];

  const mismatches = checks.filter((item) => item.actual !== expected);
  if (mismatches.length > 0) {
    console.error(`发布标签 ${rawTag}（期望版本 ${expected}）校验未通过：`);
    for (const item of mismatches) {
      console.error(`  - ${item.label}: 实际为 ${JSON.stringify(item.actual)}`);
    }
    process.exit(1);
  }

  console.log(`发布版本校验通过：全部 ${checks.length} 项同步点均匹配 ${expected}`);
}

main();
