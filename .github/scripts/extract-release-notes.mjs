#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 提取指定版本标签的发布说明，供 GitHub Release 使用。
 * 用法：node .github/scripts/extract-release-notes.mjs <tag> [output-file]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

/**
 * 转义正则表达式中的特殊字符。
 * @param {string} value 原始字符串
 * @returns {string} 转义后的字符串
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 同步执行 git 命令并返回去除首尾空白后的标准输出；失败时返回空字符串。
 * @param {string[]} args git 参数列表
 * @returns {string} 命令输出
 */
function runGit(args) {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * 获取仓库中按语义化版本倒序排列的所有 v* 标签。
 * @returns {string[]} 标签列表（由新到旧）
 */
function listVersionTags() {
  const output = runGit([
    '-c',
    'versionsort.suffix=-',
    'tag',
    '--list',
    'v*',
    '--sort=-version:refname',
  ]);
  if (!output) {
    return [];
  }
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * 解析目标标签对应的规范 Git 标签名及前一个 v* 标签。
 * @param {string} targetTag 目标标签
 * @returns {{ resolvedTag: string, prevTag: string | null }} 规范标签名与前序标签
 */
function resolveTagPair(targetTag) {
  const tags = listVersionTags();
  if (tags.length === 0) {
    return { resolvedTag: targetTag, prevTag: null };
  }

  const normalizedTag = targetTag.startsWith('v') ? targetTag : `v${targetTag}`;
  const exactIndex = tags.findIndex(
    (item) => item === targetTag || item.toLowerCase() === normalizedTag.toLowerCase(),
  );

  if (exactIndex !== -1) {
    return {
      resolvedTag: tags[exactIndex],
      prevTag: tags[exactIndex + 1] ?? null,
    };
  }

  // 若目标标签尚未存在于本地标签列表，则取当前最新的 v* 标签作为对比基线
  return {
    resolvedTag: targetTag,
    prevTag: tags[0] ?? null,
  };
}

/**
 * 解析 CHANGELOG.md 路径，优先读取当前工作目录，其次回退到仓库根目录。
 * @returns {string} CHANGELOG.md 绝对路径
 */
function resolveChangelogPath() {
  const cwdPath = path.resolve(process.cwd(), 'CHANGELOG.md');
  if (fs.existsSync(cwdPath)) {
    return cwdPath;
  }
  return path.join(REPO_ROOT, 'CHANGELOG.md');
}

/**
 * 从 CHANGELOG.md 中精准提取指定版本标签的章节正文。
 * 兼容带/不带 v 前缀、有无日期或链接后缀的标题格式。
 * @param {string} targetTag 目标版本标签
 * @returns {string | null} 提取并去除了首尾空行的章节正文；未找到时返回 null
 */
function extractFromChangelog(targetTag) {
  const changelogPath = resolveChangelogPath();
  if (!fs.existsSync(changelogPath)) {
    return null;
  }

  const content = fs.readFileSync(changelogPath, 'utf8');
  const lines = content.split(/\r?\n/);

  // 去掉可能存在的 v/V 前缀，构造精确版本标题匹配正则
  const bareVersion = targetTag.replace(/^v/i, '');
  const targetHeadingPattern = new RegExp(
    `^##\\s+\\[v?${escapeRegExp(bareVersion)}\\](?:\\s|\\(|$)`,
    'i',
  );
  const nextSectionPattern = /^##\s+\[/;

  const startIndex = lines.findIndex((line) => targetHeadingPattern.test(line.trim()));
  if (startIndex === -1) {
    return null;
  }

  const sectionLines = [];
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    if (nextSectionPattern.test(lines[i].trim())) {
      break;
    }
    sectionLines.push(lines[i]);
  }

  // 去除章节首尾多余空行
  while (sectionLines.length > 0 && sectionLines[0].trim() === '') {
    sectionLines.shift();
  }
  while (sectionLines.length > 0 && sectionLines[sectionLines.length - 1].trim() === '') {
    sectionLines.pop();
  }

  if (sectionLines.length === 0) {
    return null;
  }

  return sectionLines.join('\n');
}

/**
 * 当 CHANGELOG.md 无对应版本章节时，回退提取 git 提交日志。
 * @param {string} targetTag 目标标签
 * @param {string | null} prevTag 前一个 v* 标签
 * @returns {string} 非空的回退发布说明正文
 */
function buildFallbackNotesFromGit(targetTag, prevTag) {
  const verifiedTag = runGit(['rev-parse', '--verify', '--quiet', `${targetTag}^{commit}`]);
  const targetRef = verifiedTag ? targetTag : 'HEAD';

  let commits = '';
  if (prevTag) {
    commits = runGit([
      '-c',
      'i18n.logOutputEncoding=utf-8',
      'log',
      `${prevTag}..${targetRef}`,
      '--no-merges',
      '--pretty=format:- %s (%h)',
    ]);
  }

  // 若区间内无新增提交（例如新标签与上一标签指向同一提交）或无前序标签，则回退为最近 20 条非合并提交
  if (!commits) {
    commits = runGit([
      '-c',
      'i18n.logOutputEncoding=utf-8',
      'log',
      targetRef,
      '-n',
      '20',
      '--no-merges',
      '--pretty=format:- %s (%h)',
    ]);
  }

  if (!commits) {
    return `### 变更提交\n- 发布版本 ${targetTag}（暂无更多提交记录）`;
  }

  return `### 变更提交\n${commits}`;
}

/**
 * 组装最终的 Release 正文内容。
 * @param {string} targetTag 目标版本标签
 * @returns {string} 完整的 Markdown 发布说明（以换行符结尾）
 */
function buildReleaseNotes(targetTag) {
  const { resolvedTag, prevTag } = resolveTagPair(targetTag);
  const changelogSection = extractFromChangelog(targetTag);
  const body = changelogSection ?? buildFallbackNotesFromGit(resolvedTag, prevTag);

  const sections = [body];
  if (prevTag) {
    const repository = (process.env.GITHUB_REPOSITORY ?? '').trim();
    const compareLine = repository
      ? `**完整变更对比**：https://github.com/${repository}/compare/${prevTag}...${resolvedTag}`
      : `Full Changelog: ${prevTag}...${resolvedTag}`;
    sections.push(compareLine);
  }

  return `${sections.join('\n\n')}\n`;
}

/**
 * 命令行入口。
 */
function main() {
  const [, , rawTag, outputFile] = process.argv;
  const targetTag = (rawTag ?? '').trim();

  if (!targetTag) {
    process.stderr.write(
      '用法错误：请提供版本标签。\n示例：node .github/scripts/extract-release-notes.mjs <tag> [output-file]\n',
    );
    process.exit(1);
  }

  const releaseNotes = buildReleaseNotes(targetTag);

  if (outputFile) {
    const resolvedOutput = path.resolve(process.cwd(), outputFile);
    fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });
    fs.writeFileSync(resolvedOutput, releaseNotes, 'utf8');
    return;
  }

  process.stdout.write(releaseNotes);
}

main();
