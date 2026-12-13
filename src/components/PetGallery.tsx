import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  PET_CATEGORIES,
  PET_LIST,
  getCategoryCounts,
  getPetCategory,
  getPetProfile,
  searchPets,
  sortCategoriesByInitial,
  type CategorySortOrder,
} from "../core/petRegistry";
import type { PetCategoryId, PetId, PetProfile } from "../core/types";

const HIDE_TAGS_STORAGE_KEY = "desktop-pet.pet-gallery.hide-tags";
const CATEGORY_SORT_STORAGE_KEY = "desktop-pet.pet-gallery.category-sort-order";

function readHideTagsPreference(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(HIDE_TAGS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function persistHideTagsPreference(hidden: boolean): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(HIDE_TAGS_STORAGE_KEY, hidden ? "1" : "0");
  } catch {
    // 忽略浏览器存储受限异常
  }
}

function readCategorySortOrder(): CategorySortOrder {
  if (typeof window === "undefined") {
    return "asc";
  }
  try {
    return window.localStorage.getItem(CATEGORY_SORT_STORAGE_KEY) === "desc" ? "desc" : "asc";
  } catch {
    return "asc";
  }
}

function persistCategorySortOrder(order: CategorySortOrder): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(CATEGORY_SORT_STORAGE_KEY, order);
  } catch {
    // 忽略浏览器存储受限异常
  }
}

interface PetGalleryProps {
  currentPetId: PetId;
  flipHorizontal: boolean;
  onSelectPet: (petId: PetId) => void;
}

interface UseHorizontalScrollOptions {
  /** 是否在存在横向溢出时接管全部竖向滚轮；列表卡片行仅在未到边界时横向滚动 */
  lockVerticalWheel: boolean;
  /** 内容数量或顺序变化标识，用于列表变化后重新计算左右溢出状态 */
  contentKey: number | string;
}

/** 统一管理横向滚动条的左右溢出箭头、滚轮映射与鼠标拖拽滑动 */
function useHorizontalScroll({
  lockVerticalWheel,
  contentKey,
}: UseHorizontalScrollOptions) {
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  const [trackEl, setTrackEl] = useState<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const [isDragging, setIsDragging] = useState(false);

  const suppressClickRef = useRef(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  const updateOverflow = useCallback(() => {
    if (!trackEl) {
      return;
    }
    const left = trackEl.scrollLeft > 2;
    const right = trackEl.scrollLeft + trackEl.clientWidth < trackEl.scrollWidth - 2;
    setOverflow((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, [trackEl]);

  const scrollByStep = useCallback(
    (direction: -1 | 1) => {
      if (!trackEl) {
        return;
      }
      const step = Math.max(160, Math.round(trackEl.clientWidth * 0.65));
      trackEl.scrollBy({
        left: direction * step,
        behavior: "smooth",
      });
    },
    [trackEl]
  );

  // 监听容器尺寸、窗口尺寸及滚轮事件，及时刷新左右箭头并支持滚轮横向滑动
  useEffect(() => {
    if (!wrapEl || !trackEl) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      updateOverflow();
    });

    const handleWheel = (event: WheelEvent) => {
      const maxScroll = trackEl.scrollWidth - trackEl.clientWidth;
      if (maxScroll <= 1) {
        return;
      }
      // 触控板或横向滚轮主导时交给浏览器原生横向滚动处理
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        return;
      }
      if (Math.abs(event.deltaY) < 0.5) {
        return;
      }
      const scale =
        event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? trackEl.clientWidth : 1;
      const delta = event.deltaY * scale;
      const canLeft = trackEl.scrollLeft > 2;
      const canRight = trackEl.scrollLeft < maxScroll - 2;
      const canMove = (delta > 0 && canRight) || (delta < 0 && canLeft);

      if (!lockVerticalWheel && !canMove) {
        return;
      }

      event.preventDefault();
      trackEl.scrollLeft += delta;
      updateOverflow();
    };

    wrapEl.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("resize", updateOverflow);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        updateOverflow();
      });
      observer.observe(wrapEl);
      observer.observe(trackEl);
    }

    return () => {
      cancelAnimationFrame(frameId);
      wrapEl.removeEventListener("wheel", handleWheel);
      window.removeEventListener("resize", updateOverflow);
      observer?.disconnect();
    };
  }, [wrapEl, trackEl, lockVerticalWheel, contentKey, updateOverflow]);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
    };
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!trackEl || event.pointerType === "touch" || event.button !== 0) {
        return;
      }
      if (trackEl.scrollWidth <= trackEl.clientWidth + 2) {
        return;
      }

      cleanupDragRef.current?.();

      const startX = event.clientX;
      const startScrollLeft = trackEl.scrollLeft;
      let dragged = false;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaX = moveEvent.clientX - startX;
        if (!dragged && Math.abs(deltaX) >= 5) {
          dragged = true;
          setIsDragging(true);
        }
        if (dragged) {
          trackEl.scrollLeft = startScrollLeft - deltaX;
          updateOverflow();
        }
      };

      const finishDrag = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
        cleanupDragRef.current = null;
        if (dragged) {
          suppressClickRef.current = true;
          requestAnimationFrame(() => {
            suppressClickRef.current = false;
          });
          setIsDragging(false);
        }
      };

      cleanupDragRef.current = finishDrag;
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", finishDrag);
      window.addEventListener("pointercancel", finishDrag);
    },
    [trackEl, updateOverflow]
  );

  const handleClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      event.preventDefault();
      event.stopPropagation();
      suppressClickRef.current = false;
    }
  }, []);

  return {
    wrapRef: setWrapEl,
    trackRef: setTrackEl,
    overflow,
    isDragging,
    hasOverflow: overflow.left || overflow.right,
    updateOverflow,
    scrollByStep,
    handlePointerDown,
    handleClickCapture,
  };
}

/** 左右箭头 SVG 图标 */
function ScrollChevronIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={direction === "left" ? "M10 3.5 5.5 8 10 12.5" : "M6 3.5 10.5 8 6 12.5"}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 独立「角色库」视图：支持作品分类筛选、首字母排序切换、隐藏标签与实时搜索 */
export function PetGallery({
  currentPetId,
  flipHorizontal,
  onSelectPet,
}: PetGalleryProps) {
  const [selectedCategory, setSelectedCategory] = useState<"all" | PetCategoryId>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [hideTags, setHideTags] = useState<boolean>(() => readHideTagsPreference());
  const [categorySortOrder, setCategorySortOrder] = useState<CategorySortOrder>(() =>
    readCategorySortOrder()
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // 搜索栏展开后自动聚焦输入框
  useEffect(() => {
    if (!searchExpanded) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frameId);
  }, [searchExpanded]);

  const currentProfile = getPetProfile(currentPetId);
  const currentCategory = getPetCategory(currentProfile.categoryId);
  const categoryCounts = useMemo(() => getCategoryCounts(), []);
  const sortedCategories = useMemo(
    () => sortCategoriesByInitial(PET_CATEGORIES, categorySortOrder),
    [categorySortOrder]
  );

  const trimmedQuery = searchQuery.trim();
  const filteredPets = useMemo(
    () =>
      searchPets(
        trimmedQuery,
        selectedCategory === "all" ? undefined : selectedCategory
      ),
    [selectedCategory, trimmedQuery]
  );

  // 全部视图（无搜索词）下按当前首字母排序拆分已有角色与预留空分类
  const groupedNonEmptyCategories = useMemo(
    () =>
      sortedCategories
        .map((category) => ({
          category,
          pets: PET_LIST.filter((pet) => pet.categoryId === category.id),
        }))
        .filter((group) => group.pets.length > 0),
    [sortedCategories]
  );

  const upcomingCategories = useMemo(
    () => sortedCategories.filter((category) => (categoryCounts[category.id] ?? 0) === 0),
    [sortedCategories, categoryCounts]
  );

  const filterScroll = useHorizontalScroll({
    lockVerticalWheel: true,
    contentKey: `${sortedCategories.length}:${categorySortOrder}`,
  });

  const upcomingScroll = useHorizontalScroll({
    lockVerticalWheel: false,
    contentKey: `${upcomingCategories.length}:${categorySortOrder}`,
  });

  const activeCategory =
    selectedCategory === "all" ? null : getPetCategory(selectedCategory);
  const isSelectedCategoryEmpty =
    selectedCategory !== "all" && (categoryCounts[selectedCategory] ?? 0) === 0;

  const currentBannerStyle = {
    "--gallery-accent": currentProfile.theme.accent,
    "--gallery-accent-soft": currentProfile.theme.accentSoft,
    "--gallery-accent-border": currentProfile.theme.accentBorder,
  } as CSSProperties;

  const handleResetFilters = () => {
    setSelectedCategory("all");
    setSearchQuery("");
    setSearchExpanded(false);
  };

  const handleToggleCategorySort = () => {
    const next: CategorySortOrder = categorySortOrder === "asc" ? "desc" : "asc";
    setCategorySortOrder(next);
    persistCategorySortOrder(next);
  };

  const handleToggleHideTags = () => {
    const next = !hideTags;
    setHideTags(next);
    persistHideTagsPreference(next);
  };

  const handleSearchToggle = () => {
    if (!searchExpanded) {
      setSearchExpanded(true);
      return;
    }
    if (searchQuery === "") {
      setSearchExpanded(false);
      return;
    }
    searchInputRef.current?.focus();
  };

  const handleSearchBlur = (event: FocusEvent<HTMLDivElement>) => {
    const nextFocused = event.relatedTarget as Node | null;
    if (nextFocused && event.currentTarget.contains(nextFocused)) {
      return;
    }
    if (searchQuery === "") {
      setSearchExpanded(false);
    }
  };

  const renderPetCard = (pet: PetProfile) => {
    const selected = pet.id === currentPetId;
    const category = getPetCategory(pet.categoryId);
    const cardStyle = {
      "--card-accent": pet.theme.accent,
      "--card-accent-hover": pet.theme.accentHover,
      "--card-accent-soft": pet.theme.accentSoft,
      "--card-accent-border": pet.theme.accentBorder,
    } as CSSProperties;

    return (
      <button
        key={pet.id}
        type="button"
        className={`pet-gallery-card ${selected ? "is-selected" : ""}`}
        style={cardStyle}
        aria-pressed={selected}
        onClick={() => onSelectPet(pet.id)}
      >
        <div className="pet-gallery-card-figure">
          <img
            src={pet.assets.idle.src}
            alt={pet.assets.idle.alt}
            className={flipHorizontal ? "is-flipped" : undefined}
            draggable={false}
          />
        </div>
        <div className="pet-gallery-card-body">
          <div className="pet-gallery-card-head">
            <span className="pet-gallery-card-name" title={pet.name}>
              {pet.name}
            </span>
            {selected && <span className="pet-gallery-card-badge">当前</span>}
          </div>
          <div className="pet-gallery-card-meta">
            <span className="pet-gallery-category-badge" title={category.name}>
              {category.name}
            </span>
          </div>
          <p className="pet-gallery-card-tagline" title={pet.tagline}>
            {pet.tagline}
          </p>
          {!hideTags && pet.tags.length > 0 && (
            <div className="pet-gallery-card-tags">
              {pet.tags.map((tag) => (
                <span key={tag} className="pet-gallery-tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>
    );
  };

  return (
    <div
      className={`settings-section pet-gallery${hideTags ? " is-tags-hidden" : ""}`}
      data-setting-id="pet-selection"
    >
      {/* 顶部当前陪伴概览条 */}
      <section
        className="pet-gallery-current-banner"
        style={currentBannerStyle}
        aria-label="当前陪伴角色"
      >
        <div className="pet-gallery-current-avatar">
          <img
            src={currentProfile.assets.idle.src}
            alt={currentProfile.assets.idle.alt}
            className={flipHorizontal ? "is-flipped" : undefined}
            draggable={false}
          />
        </div>
        <div className="pet-gallery-current-info">
          <div className="pet-gallery-current-title-row">
            <span className="pet-gallery-current-label">当前陪伴</span>
            <strong className="pet-gallery-current-name" title={currentProfile.name}>
              {currentProfile.name}
            </strong>
            <span className="pet-gallery-category-badge is-accent" title={currentCategory.name}>
              {currentCategory.name}
            </span>
          </div>
          <p className="pet-gallery-current-tagline" title={currentProfile.tagline}>
            {currentProfile.tagline}
          </p>
          {!hideTags && currentProfile.tags.length > 0 && (
            <div className="pet-gallery-card-tags">
              {currentProfile.tags.map((tag) => (
                <span key={tag} className="pet-gallery-tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="pet-gallery-current-stats">
          <span className="pet-gallery-stats-count">{PET_LIST.length}</span>
          <span className="pet-gallery-stats-label">已收录角色</span>
        </div>
      </section>

      {/* 单行分类横向滑动筛选条 + 图标展开式搜索框 */}
      <div className="pet-gallery-toolbar">
        <div
          ref={filterScroll.wrapRef}
          className={[
            "pet-gallery-filters-wrap",
            filterScroll.overflow.left ? "has-overflow-left" : "",
            filterScroll.overflow.right ? "has-overflow-right" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {filterScroll.overflow.left && (
            <button
              type="button"
              className="pet-gallery-scroll-btn is-left"
              aria-label="向左滚动分类"
              title="向左滚动分类"
              onClick={() => filterScroll.scrollByStep(-1)}
            >
              <ScrollChevronIcon direction="left" />
            </button>
          )}
          <div
            ref={filterScroll.trackRef}
            className={[
              "pet-gallery-filters",
              filterScroll.hasOverflow ? "is-scrollable" : "",
              filterScroll.isDragging ? "is-dragging" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            role="group"
            aria-label="按作品分类筛选角色"
            onScroll={filterScroll.updateOverflow}
            onPointerDown={filterScroll.handlePointerDown}
            onClickCapture={filterScroll.handleClickCapture}
          >
            <button
              type="button"
              aria-pressed={selectedCategory === "all"}
              className={`pet-gallery-filter-btn ${selectedCategory === "all" ? "is-active" : ""}`}
              onClick={(event) => {
                setSelectedCategory("all");
                event.currentTarget.scrollIntoView({
                  behavior: "smooth",
                  block: "nearest",
                  inline: "nearest",
                });
              }}
            >
              <span>全部</span>
              <span className="pet-gallery-filter-count">
                {categoryCounts.all ?? PET_LIST.length}
              </span>
            </button>
            {sortedCategories.map((category) => {
              const active = selectedCategory === category.id;
              const count = categoryCounts[category.id] ?? 0;
              return (
                <button
                  key={category.id}
                  type="button"
                  aria-pressed={active}
                  className={`pet-gallery-filter-btn ${active ? "is-active" : ""} ${
                    count === 0 ? "is-empty-category" : ""
                  }`}
                  onClick={(event) => {
                    setSelectedCategory(category.id);
                    event.currentTarget.scrollIntoView({
                      behavior: "smooth",
                      block: "nearest",
                      inline: "nearest",
                    });
                  }}
                >
                  <span>{category.name}</span>
                  <span className="pet-gallery-filter-count">{count}</span>
                </button>
              );
            })}
          </div>
          {filterScroll.overflow.right && (
            <button
              type="button"
              className="pet-gallery-scroll-btn is-right"
              aria-label="向右滚动分类"
              title="向右滚动分类"
              onClick={() => filterScroll.scrollByStep(1)}
            >
              <ScrollChevronIcon direction="right" />
            </button>
          )}
        </div>

        <div className="pet-gallery-toolbar-actions">
          <button
            type="button"
            className="pet-gallery-tool-btn pet-gallery-sort-btn"
            data-sort-order={categorySortOrder}
            aria-label={
              categorySortOrder === "asc"
                ? "当前分类按首字母正序（A-Z），点击切换倒序"
                : "当前分类按首字母倒序（Z-A），点击切换正序"
            }
            title={
              categorySortOrder === "asc"
                ? "分类按首字母正序（A-Z），点击切换为倒序（Z-A）"
                : "分类按首字母倒序（Z-A），点击切换为正序（A-Z）"
            }
            onClick={handleToggleCategorySort}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              {categorySortOrder === "asc" ? (
                <path
                  d="M4.5 2.5v11m0 0-2-2m2 2 2-2M9 4h4.5M9 8h3.5M9 12h2.5"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : (
                <path
                  d="M4.5 13.5v-11m0 0-2 2m2-2 2 2M9 4h2.5M9 8h3.5M9 12h4.5"
                  stroke="currentColor"
                  strokeWidth="1.45"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
            <span className="pet-gallery-tool-label">
              {categorySortOrder === "asc" ? "A-Z" : "Z-A"}
            </span>
          </button>

          <button
            type="button"
            className={`pet-gallery-tool-btn pet-gallery-tags-toggle ${hideTags ? "is-active" : ""}`}
            aria-pressed={hideTags}
            aria-label={hideTags ? "已隐藏角色标签，点击显示" : "隐藏角色标签"}
            title={hideTags ? "当前已隐藏角色标签，点击恢复显示" : "隐藏角色标签"}
            onClick={handleToggleHideTags}
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7a1 1 0 0 1 .7.3l4.6 4.6a1 1 0 0 1 0 1.4l-4.7 4.7a1 1 0 0 1-1.4 0L2.8 8.9a1 1 0 0 1-.3-.7Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" />
              {hideTags && (
                <path
                  d="M2.5 13.5 13.5 2.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              )}
            </svg>
            <span className="pet-gallery-tool-label">
              {hideTags ? "显示标签" : "隐藏标签"}
            </span>
          </button>

          <div
            className={`pet-gallery-search ${searchExpanded ? "is-expanded" : ""}`}
            onBlur={handleSearchBlur}
          >
            <button
              type="button"
              className="pet-gallery-search-toggle"
              aria-label={searchExpanded ? "搜索角色" : "展开角色搜索"}
              aria-expanded={searchExpanded}
              title={searchExpanded ? "搜索角色" : "展开角色搜索"}
              onClick={handleSearchToggle}
            >
              <svg
                className="pet-gallery-search-icon"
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
            </button>
            <input
              ref={searchInputRef}
              type="text"
              className="pet-gallery-search-input"
              placeholder="搜索角色名、描述、标签..."
              value={searchQuery}
              tabIndex={searchExpanded ? 0 : -1}
              aria-label="搜索角色"
              aria-hidden={!searchExpanded || undefined}
              spellCheck={false}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setSearchQuery("");
                  setSearchExpanded(false);
                  event.currentTarget.blur();
                }
              }}
            />
            {searchExpanded && searchQuery.length > 0 && (
              <button
                type="button"
                className="pet-gallery-search-clear"
                onClick={() => {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                }}
                aria-label="清空搜索词"
                title="清空搜索词"
              >
                ✕
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 主展示区：按全部/特定分类/搜索空结果切换 */}
      {selectedCategory === "all" && trimmedQuery.length === 0 ? (
        <div className="pet-gallery-grouped-list">
          {groupedNonEmptyCategories.map(({ category, pets }) => (
            <section key={category.id} className="pet-gallery-group">
              <div className="pet-gallery-group-header">
                <div className="pet-gallery-group-title-wrap">
                  <h2 className="pet-gallery-group-title" title={category.name}>
                    {category.name}
                  </h2>
                  <span className="pet-gallery-group-count">{pets.length} 位</span>
                </div>
                <p className="pet-gallery-group-desc" title={category.description}>
                  {category.description}
                </p>
              </div>
              <div className="pet-gallery-grid">
                {pets.map((pet) => renderPetCard(pet))}
              </div>
            </section>
          ))}

          {upcomingCategories.length > 0 && (
            <section className="pet-gallery-upcoming" aria-label="即将入驻系列">
              <div className="pet-gallery-group-header">
                <div className="pet-gallery-group-title-wrap">
                  <h2 className="pet-gallery-group-title" title="即将入驻系列">
                    即将入驻系列
                  </h2>
                  <span className="pet-gallery-group-count">
                    {upcomingCategories.length} 个扩展位
                  </span>
                </div>
                <p
                  className="pet-gallery-group-desc"
                  title="已预留多作品扩展分类，后续版本更新角色后将在此自动展示"
                >
                  已预留多作品扩展分类，后续版本更新角色后将在此自动展示
                </p>
              </div>
              <div
                ref={upcomingScroll.wrapRef}
                className={[
                  "pet-gallery-upcoming-wrap",
                  upcomingScroll.overflow.left ? "has-overflow-left" : "",
                  upcomingScroll.overflow.right ? "has-overflow-right" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {upcomingScroll.overflow.left && (
                  <button
                    type="button"
                    className="pet-gallery-scroll-btn is-left"
                    aria-label="向左滚动即将入驻系列"
                    title="向左滚动即将入驻系列"
                    onClick={() => upcomingScroll.scrollByStep(-1)}
                  >
                    <ScrollChevronIcon direction="left" />
                  </button>
                )}
                <div
                  ref={upcomingScroll.trackRef}
                  className={[
                    "pet-gallery-upcoming-grid",
                    upcomingScroll.hasOverflow ? "is-scrollable" : "",
                    upcomingScroll.isDragging ? "is-dragging" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onScroll={upcomingScroll.updateOverflow}
                  onPointerDown={upcomingScroll.handlePointerDown}
                  onClickCapture={upcomingScroll.handleClickCapture}
                >
                  {upcomingCategories.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      className="pet-gallery-upcoming-card"
                      onClick={() => setSelectedCategory(category.id)}
                    >
                      <div className="pet-gallery-upcoming-head">
                        <span className="pet-gallery-upcoming-name" title={category.name}>
                          {category.name}
                        </span>
                        <span className="pet-gallery-upcoming-badge">待入驻</span>
                      </div>
                      <p className="pet-gallery-upcoming-desc" title={category.description}>
                        {category.description}
                      </p>
                    </button>
                  ))}
                </div>
                {upcomingScroll.overflow.right && (
                  <button
                    type="button"
                    className="pet-gallery-scroll-btn is-right"
                    aria-label="向右滚动即将入驻系列"
                    title="向右滚动即将入驻系列"
                    onClick={() => upcomingScroll.scrollByStep(1)}
                  >
                    <ScrollChevronIcon direction="right" />
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      ) : isSelectedCategoryEmpty && trimmedQuery.length === 0 && activeCategory ? (
        <div className="pet-gallery-empty-state">
          <div className="pet-gallery-empty-badge" title={activeCategory.name}>
            {activeCategory.name}
          </div>
          <h2 className="pet-gallery-empty-title" title="该系列角色正在筹备中">
            该系列角色正在筹备中
          </h2>
          <p className="pet-gallery-empty-desc">
            {activeCategory.description}。该系列暂未收录可切换角色，请先查看其他已收录角色。
          </p>
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            onClick={() => setSelectedCategory("all")}
          >
            查看全部角色
          </button>
        </div>
      ) : filteredPets.length === 0 ? (
        <div className="pet-gallery-empty-state">
          <h2 className="pet-gallery-empty-title" title="没有找到匹配的角色">
            没有找到匹配的角色
          </h2>
          <p className="pet-gallery-empty-desc">
            {trimmedQuery
              ? `未找到与「${trimmedQuery}」匹配的宠物角色，可以尝试更换关键词或切换分类。`
              : "当前筛选条件下暂无可显示的角色。"}
          </p>
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            onClick={handleResetFilters}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <div className="pet-gallery-grouped-list">
          {activeCategory && trimmedQuery.length === 0 && (
            <div className="pet-gallery-group-header">
              <div className="pet-gallery-group-title-wrap">
                <h2 className="pet-gallery-group-title" title={activeCategory.name}>
                  {activeCategory.name}
                </h2>
                <span className="pet-gallery-group-count">
                  {filteredPets.length} 位
                </span>
              </div>
              <p className="pet-gallery-group-desc" title={activeCategory.description}>
                {activeCategory.description}
              </p>
            </div>
          )}
          <div className="pet-gallery-grid">
            {filteredPets.map((pet) => renderPetCard(pet))}
          </div>
        </div>
      )}
    </div>
  );
}

export default PetGallery;
