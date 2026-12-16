import { describe, expect, it } from "vitest";
import { RECENT_CHANGELOG_RELEASES, parseChangelogReleases } from "./aboutChangelog";

describe("aboutChangelog", () => {
  it("跳过 Unreleased 并映射 Added/Changed/Fixed/Removed 区段标题", () => {
    const sample = `# Changelog

## [Unreleased]

### Added
- 未发布草稿内容

## [v0.19.0] - 2026-12-15

### Added
- **新增关于页**：支持版本检测与更新日志弹窗（\`about.rs\`）

### Changed
- 调整侧栏折叠宽度与图标尺寸

### Fixed
- 修复 [某链接](https://example.com) 的边界问题

### Removed
- 移除废弃的旧版入口
`;

    const releases = parseChangelogReleases(sample, 6);
    expect(releases).toHaveLength(1);
    expect(releases[0]).toEqual({
      version: "v0.19.0",
      date: "2026-12-15",
      sections: [
        {
          heading: "新增",
          items: ["新增关于页：支持版本检测与更新日志弹窗（about.rs）"],
        },
        {
          heading: "变更",
          items: ["调整侧栏折叠宽度与图标尺寸"],
        },
        {
          heading: "修复",
          items: ["修复 某链接 的边界问题"],
        },
        {
          heading: "移除",
          items: ["移除废弃的旧版入口"],
        },
      ],
    });
  });

  it("优雅处理多行折行条目、缩进子条目与自定义小节标题", () => {
    const sample = `## [v0.15.0] - 2026-12-02

### Added
- **主条目**：
  - 子条目一
  - 子条目二
- 第一行英文描述
  wrapped continuation line
- 中文多行条目第一句
  紧接着的中文第二句

### Notes
- 保留未知小节名称
`;

    const releases = parseChangelogReleases(sample, 6);
    expect(releases).toHaveLength(1);
    expect(releases[0].sections).toEqual([
      {
        heading: "新增",
        items: [
          "主条目：",
          "子条目一",
          "子条目二",
          "第一行英文描述 wrapped continuation line",
          "中文多行条目第一句紧接着的中文第二句",
        ],
      },
      {
        heading: "Notes",
        items: ["保留未知小节名称"],
      },
    ]);
  });

  it("遵守 limit 参数、忽略空区段、围栏代码块与参考链接定义", () => {
    const sample = `## [v1.3.0] - 2026-04-01

### Added
- 第一项
\`\`\`markdown
## [v9.9.9] - 2099-01-01
- 假标题不应被解析
\`\`\`

### Fixed

## [v1.2.0] - 2026-03-01
- 无三级标题时的兜底条目

## [v1.1.0] - 2026-02-01
### Changed
- 第三个版本

[ref]: https://example.com
`;

    const limited = parseChangelogReleases(sample, 2);
    expect(limited).toHaveLength(2);
    expect(limited.map((r) => r.version)).toEqual(["v1.3.0", "v1.2.0"]);
    expect(limited[0].sections).toEqual([
      { heading: "新增", items: ["第一项"] },
    ]);
    expect(limited[1].sections).toEqual([
      { heading: "更新内容", items: ["无三级标题时的兜底条目"] },
    ]);

    expect(parseChangelogReleases(sample, 0)).toEqual([]);
    expect(parseChangelogReleases("", 6)).toEqual([]);
  });

  it("从仓库 CHANGELOG.md 解析 RECENT_CHANGELOG_RELEASES 且不包含 Unreleased", () => {
    expect(RECENT_CHANGELOG_RELEASES).toHaveLength(6);
    expect(RECENT_CHANGELOG_RELEASES[0].version).toBe("v0.20.0");
    expect(RECENT_CHANGELOG_RELEASES[0].date).toBe("2026-12-16");

    for (const release of RECENT_CHANGELOG_RELEASES) {
      expect(release.version.toLowerCase()).not.toBe("unreleased");
      expect(release.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(release.sections.length).toBeGreaterThan(0);
      for (const section of release.sections) {
        expect(["新增", "变更", "修复", "移除"]).toContain(section.heading);
        expect(section.items.length).toBeGreaterThan(0);
      }
    }
  });
});
