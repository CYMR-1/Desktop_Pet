import rawChangelog from "../../CHANGELOG.md?raw";

/** 单个版本下的变更分类区段 */
export interface ChangelogSection {
  heading: string;
  items: string[];
}

/** 单条已解析的版本更新日志 */
export interface ChangelogRelease {
  version: string;
  date: string;
  sections: ChangelogSection[];
}

const SECTION_HEADING_MAP: Record<string, string> = {
  added: "新增",
  changed: "变更",
  fixed: "修复",
  removed: "移除",
};

const RELEASE_HEADING_RE = /^##\s+\[([^\]]+)\](?:\s*[-–—]\s*(.+?))?\s*$/;
const SECTION_HEADING_RE = /^###\s+(.+?)\s*$/;
const BULLET_LINE_RE = /^\s*(?:[-*+]|\d+\.)\s+(.+?)\s*$/;
const REFERENCE_LINK_DEF_RE = /^\[[^\]]+\]:\s+/;

function mapSectionHeading(rawHeading: string): string {
  const trimmed = rawHeading.trim();
  return SECTION_HEADING_MAP[trimmed.toLowerCase()] ?? trimmed;
}

function cleanInlineMarkdown(rawText: string): string {
  return rawText
    .replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function appendContinuation(current: string, addition: string): string {
  if (!current) {
    return addition;
  }
  if (!addition) {
    return current;
  }
  const lastChar = current[current.length - 1];
  const firstChar = addition[0];
  const isCjkBoundary =
    /[\u4e00-\u9fff，。：；、（）「」！？]/.test(lastChar) &&
    /[\u4e00-\u9fff]/.test(firstChar);
  return isCjkBoundary ? `${current}${addition}` : `${current} ${addition}`;
}

function finalizeRelease(release: ChangelogRelease | null): ChangelogRelease | null {
  if (!release) {
    return null;
  }
  const sections = release.sections.filter((section) => section.items.length > 0);
  if (sections.length === 0) {
    return null;
  }
  return {
    version: release.version,
    date: release.date,
    sections,
  };
}

/**
 * 解析 Keep a Changelog 风格的变更日志 Markdown，提取最近若干个正式版本记录
 *
 * - 自动跳过 `## [Unreleased]` 未发布区段
 * - 将 `Added` / `Changed` / `Fixed` / `Removed` 映射为中文区段标题
 * - 支持多行折行续写与缩进子条目，并清理轻量行内 Markdown 标记
 */
export function parseChangelogReleases(markdown: string, limit = 6): ChangelogRelease[] {
  const maxReleases = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 6;
  if (maxReleases === 0 || !markdown) {
    return [];
  }

  const lines = markdown.split(/\r?\n/);
  const releases: ChangelogRelease[] = [];

  let currentRelease: ChangelogRelease | null = null;
  let currentSection: ChangelogSection | null = null;
  let skippingRelease = false;
  let inFence = false;
  let canContinueBullet = false;

  const pushCurrentRelease = () => {
    const finalized = finalizeRelease(currentRelease);
    currentRelease = null;
    currentSection = null;
    canContinueBullet = false;
    if (finalized) {
      releases.push(finalized);
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      canContinueBullet = false;
      continue;
    }
    if (inFence) {
      continue;
    }

    const releaseMatch = RELEASE_HEADING_RE.exec(trimmed);
    if (releaseMatch) {
      pushCurrentRelease();
      if (releases.length >= maxReleases) {
        break;
      }

      const rawVersion = releaseMatch[1].trim();
      const rawDate = (releaseMatch[2] ?? "").trim();
      if (rawVersion.toLowerCase() === "unreleased") {
        skippingRelease = true;
      } else {
        skippingRelease = false;
        currentRelease = {
          version: rawVersion,
          date: rawDate,
          sections: [],
        };
      }
      continue;
    }

    if (!currentRelease || skippingRelease) {
      continue;
    }

    const sectionMatch = SECTION_HEADING_RE.exec(trimmed);
    if (sectionMatch) {
      currentSection = {
        heading: mapSectionHeading(sectionMatch[1]),
        items: [],
      };
      currentRelease.sections.push(currentSection);
      canContinueBullet = false;
      continue;
    }

    if (!trimmed) {
      canContinueBullet = false;
      continue;
    }

    if (REFERENCE_LINK_DEF_RE.test(trimmed)) {
      canContinueBullet = false;
      continue;
    }

    const bulletMatch = BULLET_LINE_RE.exec(rawLine);
    if (bulletMatch) {
      const cleaned = cleanInlineMarkdown(bulletMatch[1]);
      if (!cleaned) {
        continue;
      }
      if (!currentSection) {
        currentSection = {
          heading: "更新内容",
          items: [],
        };
        currentRelease.sections.push(currentSection);
      }
      currentSection.items.push(cleaned);
      canContinueBullet = true;
      continue;
    }

    if (canContinueBullet && currentSection && currentSection.items.length > 0) {
      const continuation = cleanInlineMarkdown(trimmed);
      if (continuation) {
        const lastIdx = currentSection.items.length - 1;
        currentSection.items[lastIdx] = appendContinuation(
          currentSection.items[lastIdx],
          continuation
        );
      }
    }
  }

  if (releases.length < maxReleases) {
    pushCurrentRelease();
  }

  return releases.slice(0, maxReleases);
}

/** 随设置窗口打包的最近 6 个版本更新日志 */
export const RECENT_CHANGELOG_RELEASES: readonly ChangelogRelease[] =
  parseChangelogReleases(rawChangelog, 6);
