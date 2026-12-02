import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioSectionId } from "../../../core/types";
import { SEARCH_INDEX, type SettingsSearchEntry } from "../registry/sectionRegistry";
import { useSettingsState } from "../store/SettingsContext";

export interface SettingsSearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectEntry: (
    section: StudioSectionId,
    settingId: string,
    focusGroup?: string
  ) => void;
}

/** 全局设置项快速检索弹窗（Ctrl+K 呼出，支持上下键选择、Enter 直达与 Esc 关闭） */
export function SettingsSearchModal({
  open,
  onClose,
  onSelectEntry,
}: SettingsSearchModalProps) {
  const { visibleFeatureDescriptors } = useSettingsState();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const visibleFeatureSet = useMemo(
    () => new Set(visibleFeatureDescriptors.map((item) => item.id)),
    [visibleFeatureDescriptors]
  );

  const availableEntries = useMemo(
    () =>
      SEARCH_INDEX.filter(
        (entry) => !entry.featureId || visibleFeatureSet.has(entry.featureId)
      ),
    [visibleFeatureSet]
  );

  const filteredEntries = useMemo<readonly SettingsSearchEntry[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return availableEntries;
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    return availableEntries.filter((entry) => {
      const haystack = [
        entry.label,
        entry.description,
        entry.sectionLabel,
        ...entry.keywords,
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [availableEntries, query]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setQuery("");
    setSelectedIndex(0);
    const frameId = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frameId);
  }, [open]);

  useEffect(() => {
    setSelectedIndex((prev) =>
      filteredEntries.length === 0 ? 0 : Math.min(prev, filteredEntries.length - 1)
    );
  }, [filteredEntries.length]);

  if (!open) {
    return null;
  }

  const commitSelection = (entry: SettingsSearchEntry | undefined) => {
    if (!entry) {
      return;
    }
    onClose();
    onSelectEntry(entry.section, entry.settingId, entry.focusGroup);
  };

  return (
    <div
      className="settings-search-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="settings-search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="全局设置搜索"
      >
        <div className="settings-search-input-wrap">
          <svg
            className="sidebar-search-icon"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="m13.2 13.2 3.3 3.3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <input
            ref={inputRef}
            type="text"
            className="settings-search-input"
            placeholder="输入中文或英文关键词搜索设置项（如：置顶、看屏、pixel、key）..."
            value={query}
            aria-label="搜索设置项"
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
                return;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelectedIndex((prev) =>
                  filteredEntries.length === 0
                    ? 0
                    : (prev + 1) % filteredEntries.length
                );
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedIndex((prev) =>
                  filteredEntries.length === 0
                    ? 0
                    : (prev - 1 + filteredEntries.length) % filteredEntries.length
                );
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                commitSelection(filteredEntries[selectedIndex]);
              }
            }}
          />
          <kbd className="sidebar-search-kbd">Esc</kbd>
        </div>

        <div className="settings-search-results" role="listbox" aria-label="匹配的设置项">
          {filteredEntries.length === 0 ? (
            <div className="settings-search-empty">
              未找到与「{query.trim()}」匹配的设置项
            </div>
          ) : (
            filteredEntries.map((entry, index) => {
              const selected = index === selectedIndex;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`settings-search-item ${selected ? "is-selected" : ""}`}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => commitSelection(entry)}
                >
                  <span className="settings-search-item-main">
                    <span className="settings-search-item-title">{entry.label}</span>
                    <span className="settings-search-item-desc">{entry.description}</span>
                  </span>
                  <span className="settings-search-item-section">
                    {entry.sectionLabel}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="settings-search-footer">
          <span>↑↓ 选择设置项 · Enter 直达定位</span>
          <span>共 {filteredEntries.length} 项</span>
        </div>
      </div>
    </div>
  );
}
