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
  fs.rmSync(zipPath, { force: true });

  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${PORTABLE_DIR}' -DestinationPath '${zipPath}' -Force`,
    ],
    { stdio: "inherit" }
  );

  process.stdout.write(
    `已生成多文件便携目录：${PORTABLE_DIR}\n已生成便携压缩包：${zipPath}\n`
  );
}

main();
