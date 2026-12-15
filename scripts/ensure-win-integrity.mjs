#!/usr/bin/env node
/**
 * Windows 完整性级别预检与自动修复脚本。
 *
 * OpenAI Codex 的 Windows 沙箱（CodexSandboxUsers）在工作区执行后，
 * 会给项目根目录写入 `Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)`，
 * 导致编译出的桌面端 `.exe` 以低完整性级别运行，进而在初始化 WebView2
 * 时无法访问中完整性的 `%LOCALAPPDATA%\com.cymr.desktop-pet\EBWebView` 并触发
 * `HRESULT(0x800700AA)`（"请求的资源在使用中。"）。
 *
 * 本脚本在 `npm run tauri` / `npm run build:win` 执行前自动检测并恢复
 * 中完整性级别（`Medium Mandatory Level`），仅做最小权限修复，不改写其他 ACL。
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

/** 将 Windows 控制台命令输出的字节流同时按 UTF-8 与 GB18030 解码，兼容英文与简体中文 CP936 环境 */
function decodeConsoleOutput(output) {
  if (output == null) {
    return "";
  }
  if (typeof output === "string") {
    return output;
  }
  const buf = Buffer.from(output);
  const utf8Text = buf.toString("utf8");
  try {
    const gbText = new TextDecoder("gb18030").decode(buf);
    return gbText === utf8Text ? utf8Text : `${utf8Text}\n${gbText}`;
  } catch {
    return utf8Text;
  }
}

/** 提取异常中的可读文本（优先解码子进程 stderr / stdout 的 CP936/UTF-8 字节流） */
function formatExecErrorDetail(error) {
  if (error && typeof error === "object") {
    const parts = [];
    if ("stderr" in error && error.stderr) {
      parts.push(decodeConsoleOutput(error.stderr).trim());
    }
    if ("stdout" in error && error.stdout) {
      parts.push(decodeConsoleOutput(error.stdout).trim());
    }
    const streamText = parts.filter(Boolean).join(" | ");
    if (streamText) {
      return streamText;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

/** 检查 icacls 输出是否包含低完整性标签（兼容英文与中文系统输出） */
function hasLowIntegrityLabel(aclOutput) {
  return /(?:Low Mandatory Level|低强制级别)/i.test(aclOutput);
}

/** 读取目标路径当前的 NTFS ACL 与完整性标签文本 */
function inspectAcl(targetPath) {
  return decodeConsoleOutput(
    execFileSync("icacls", [targetPath], {
      stdio: ["ignore", "pipe", "pipe"],
    })
  );
}

/**
 * 若目标路径存在且携带低完整性标签，则将其恢复为 Medium 完整性级别。
 * 目录使用 `(OI)(CI)M` 由内核自动向子项继承，文件使用 `M`。
 */
function repairIntegrityIfNeeded(targetPath, isDirectory) {
  if (!fs.existsSync(targetPath)) {
    return false;
  }
  const aclOutput = inspectAcl(targetPath);
  if (!hasLowIntegrityLabel(aclOutput)) {
    return false;
  }
  const levelSpec = isDirectory ? "(OI)(CI)M" : "M";
  execFileSync("icacls", [targetPath, "/setintegritylevel", levelSpec], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return true;
}

function main() {
  if (process.platform !== "win32") {
    return;
  }

  // 优先检查并修复仓库根目录（正常情况下通过继承会一并覆盖下方构建产物）
  const rootRepaired = repairIntegrityIfNeeded(REPO_ROOT, true);
  if (rootRepaired) {
    process.stdout.write(
      "[Desktop Pet] 检测到项目目录带有 Low Mandatory Level（通常由 Codex Windows 沙箱写入），已自动恢复为 Medium 完整性级别。\n"
    );
  }

  // 兜底复核既有构建目录与可执行文件（防子项断继承或单文件残留低完整性标签）
  const buildTargets = [
    { rel: path.join("src-tauri", "target", "debug"), isDir: true },
    { rel: path.join("src-tauri", "target", "release"), isDir: true },
    { rel: path.join("src-tauri", "target", "debug", "desktop-pet.exe"), isDir: false },
    { rel: path.join("src-tauri", "target", "release", "desktop-pet.exe"), isDir: false },
    { rel: path.join("src-tauri", "target", "release", "DesktopPet.exe"), isDir: false },
  ];

  for (const target of buildTargets) {
    const absPath = path.join(REPO_ROOT, target.rel);
    if (repairIntegrityIfNeeded(absPath, target.isDir)) {
      process.stdout.write(
        `[Desktop Pet] 已自动恢复残留构建产物的 Medium 完整性级别：${target.rel}\n`
      );
    }
  }
}

try {
  main();
} catch (error) {
  const detail = formatExecErrorDetail(error);
  process.stderr.write(
    `[Desktop Pet] 检查或修复 Windows 完整性级别失败（${detail}）。若后续启动 WebView2 报 0x800700AA，请在普通终端执行：\n` +
      `  icacls "${REPO_ROOT}" /setintegritylevel "(OI)(CI)M"\n`
  );
  // 不阻塞 CI 或无权限沙箱子命令的继续执行
  process.exit(0);
}
