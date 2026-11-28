#!/usr/bin/env node
/**
 * 将 Release 可执行文件与外置宠物资源组装为多文件便携目录及 ZIP 压缩包。
 * 目录结构：
 *   DesktopPet-win-x64/
 *   ├── DesktopPet.exe
 *   └── resources/
 *       ├── petCatalog.json
 *       └── pets/
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const RELEASE_DIR = path.join(REPO_ROOT, "src-tauri", "target", "release");
const SOURCE_EXE = path.join(RELEASE_DIR, "desktop-pet.exe");
const SOURCE_CATALOG = path.join(REPO_ROOT, "src", "core", "petCatalog.json");
const SOURCE_PETS_DIR = path.join(REPO_ROOT, "src", "assets", "pets");
const PORTABLE_DIR = path.join(RELEASE_DIR, "DesktopPet-win-x64");

function ensureExists(targetPath, label) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`缺少${label}：${targetPath}`);
  }
}

function main() {
  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
  );
  const version = pkgJson.version || "0.0.0";

  ensureExists(SOURCE_EXE, "Release 可执行文件（请先运行 npm.cmd run build:win 或 cargo build --release）");
  ensureExists(SOURCE_CATALOG, "角色目录清单 petCatalog.json");
  ensureExists(SOURCE_PETS_DIR, "宠物资源目录 src/assets/pets");

  // 清理旧输出目录并重新组装
  fs.rmSync(PORTABLE_DIR, { recursive: true, force: true });
  const resourcesDir = path.join(PORTABLE_DIR, "resources");
  fs.mkdirSync(resourcesDir, { recursive: true });

  fs.copyFileSync(SOURCE_EXE, path.join(PORTABLE_DIR, "DesktopPet.exe"));
  fs.copyFileSync(SOURCE_CATALOG, path.join(resourcesDir, "petCatalog.json"));
  fs.cpSync(SOURCE_PETS_DIR, path.join(resourcesDir, "pets"), { recursive: true });

  const zipPath = path.join(RELEASE_DIR, `DesktopPet-${version}-win-x64.zip`);
  const zipTmpPath = path.join(RELEASE_DIR, `DesktopPet-${version}-win-x64.tmp.zip`);
  fs.rmSync(zipTmpPath, { force: true });

  try {
    // 通过环境变量传参，避免路径含单引号或特殊字符导致 PowerShell 注入或解析失败。
    // 需要显式 Import-Module 并配合 -ExecutionPolicy Bypass：
    //   1) 子进程（-NoProfile）偶发无法自动加载 Microsoft.PowerShell.Archive；
    //   2) 系统执行策略为 RemoteSigned/Restricted 时会拒绝加载该模块的 .psm1 脚本；
    //      这里仅对本一次性子进程放宽策略，不修改系统全局设置。
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Import-Module Microsoft.PowerShell.Archive -Force -ErrorAction Stop; Compress-Archive -LiteralPath $env:PORTABLE_SOURCE -DestinationPath $env:PORTABLE_ZIP_TMP -Force",
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          PORTABLE_SOURCE: PORTABLE_DIR,
          PORTABLE_ZIP_TMP: zipTmpPath,
        },
      }
    );

    if (!fs.existsSync(zipTmpPath) || fs.statSync(zipTmpPath).size === 0) {
      throw new Error(`便携压缩包生成失败或为空：${zipTmpPath}`);
    }

    // 临时压缩包验证通过后再原子替换正式产物，保留旧包直至新包完整就绪
    fs.renameSync(zipTmpPath, zipPath);
  } catch (error) {
    fs.rmSync(zipTmpPath, { force: true });
    throw error;
  }

  process.stdout.write(
    `已生成多文件便携目录：${PORTABLE_DIR}\n已生成便携压缩包：${zipPath}\n`
  );
}

main();
