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
import type { PetCategory, PetCategoryId, PetId, PetProfile } from "../core/types";

const CATEGORY_SORT_STORAGE_KEY = "desktop-pet.pet-gallery.category-sort-order";
const COLLAPSED_CATEGORIES_STORAGE_KEY = "desktop-pet.pet-gallery.collapsed-categories";

function readCollapsedCategories(): PetCategoryId[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(COLLAPSED_CATEGORIES_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    // 仅保留非空字符串分类标识并去重，容错损坏数据
    return Array.from(
      new Set(
        parsed.filter(
          (item): item is PetCategoryId => typeof item === "string" && item.length > 0
        )
      )
    );
  } catch {
    return [];
  }
}

function persistCollapsedCategories(categoryIds: readonly PetCategoryId[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      COLLAPSED_CATEGORIES_STORAGE_KEY,
      JSON.stringify(categoryIds)
    );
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
  const cleanupClickSuppressRef = useRef<(() => void) | null>(null);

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
      cleanupClickSuppressRef.current?.();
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
      // 点在底部原生滚动条轨道上时交由浏览器原生拖拽，避免与内容抓手拖拽反向冲突
      const trackRect = trackEl.getBoundingClientRect();
      if (event.clientY >= trackRect.top + trackEl.clientTop + trackEl.clientHeight) {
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
          cleanupClickSuppressRef.current?.();
          suppressClickRef.current = true;
          // 在 window 捕获阶段兜底拦截拖拽结束产生的 click，防止指针微移出轨道后误触父卡片
          const handleWindowClickCapture = (clickEvent: MouseEvent) => {
            clickEvent.preventDefault();
            clickEvent.stopPropagation();
            cleanupClickSuppressRef.current?.();
          };
          const frameId = requestAnimationFrame(() => {
            cleanupClickSuppressRef.current?.();
          });
          cleanupClickSuppressRef.current = () => {
            cancelAnimationFrame(frameId);
            window.removeEventListener("click", handleWindowClickCapture, true);
            suppressClickRef.current = false;
            cleanupClickSuppressRef.current = null;
          };
          window.addEventListener("click", handleWindowClickCapture, true);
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
      cleanupClickSuppressRef.current?.();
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

const CHEVRON_PATHS = {
  left: "M10 3.5 5.5 8 10 12.5",
  right: "M6 3.5 10.5 8 6 12.5",
  down: "M3.5 6 8 10.5 12.5 6",
} as const;

/** 通用滚动与分类折叠方向箭头 SVG 图标 */
function ChevronIcon({
  direction,
  size,
}: {
  direction: keyof typeof CHEVRON_PATHS;
  size?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={CHEVRON_PATHS[direction]}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 角色卡片底部的横向可滚动标签栏（支持滚轮横向滑动与鼠标拖拽且不误触选卡） */
function PetCardTags({ tags }: { tags: readonly string[] }) {
  const scroll = useHorizontalScroll({
    lockVerticalWheel: false,
    contentKey: tags.join("|"),
  });

  return (
    <div
      ref={scroll.wrapRef}
      className={[
        "pet-gallery-card-tags-wrap",
        scroll.overflow.left ? "has-overflow-left" : "",
        scroll.overflow.right ? "has-overflow-right" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          event.stopPropagation();
        }
      }}
    >
      <div
        ref={scroll.trackRef}
        className={[
          "pet-gallery-card-tags",
          scroll.hasOverflow ? "is-scrollable" : "",
          scroll.isDragging ? "is-dragging" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onScroll={scroll.updateOverflow}
        onPointerDown={scroll.handlePointerDown}
        onClickCapture={scroll.handleClickCapture}
        onClick={(event) => {
          // 点击滚动条或轨道空白区域时不触发父卡片选中
          if (event.target === event.currentTarget) {
            event.stopPropagation();
          }
        }}
      >
        {tags.map((tag) => (
          <span key={tag} className="pet-gallery-tag">
            {tag}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 分类标题、统计数量与描述文字区域 */
function CategoryHeaderMain({
  title,
  countLabel,
  description,
}: {
  title: string;
  countLabel: string;
  description: string;
}) {
  return (
    <div className="pet-gallery-group-header-main">
      <div className="pet-gallery-group-title-wrap">
        <h2 className="pet-gallery-group-title" title={title}>
          {title}
        </h2>
        <span className="pet-gallery-group-count">{countLabel}</span>
      </div>
      <p className="pet-gallery-group-desc" title={description}>
        {description}
      </p>
    </div>
  );
}

interface TooltipPlacement {
  vertical: "top" | "bottom";
  horizontal: "center" | "left" | "right";
}

interface PetGalleryCardProps {
  pet: PetProfile;
  selected: boolean;
  flipHorizontal: boolean;
  onSelectPet: (petId: PetId) => void;
}

/** 单个角色卡片及其边界自适应的完整简介悬浮浮层 */
function PetGalleryCard({
  pet,
  selected,
  flipHorizontal,
  onSelectPet,
}: PetGalleryCardProps) {
  const category = getPetCategory(pet.categoryId);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<TooltipPlacement>({
    vertical: "top",
    horizontal: "center",
  });

  const cardStyle = {
    "--card-accent": pet.theme.accent,
    "--card-accent-hover": pet.theme.accentHover,
    "--card-accent-soft": pet.theme.accentSoft,
    "--card-accent-border": pet.theme.accentBorder,
  } as CSSProperties;

  // 根据滚动容器或视口边界计算悬浮简介的上下弹出方向与左右对齐方式
  const updateTooltipPlacement = useCallback(() => {
    const slot = slotRef.current;
    if (!slot || typeof window === "undefined") {
      return;
    }
    const containerRect = slot.closest(".settings-content")?.getBoundingClientRect();
    const bounds = containerRect ?? {
      top: 0,
      left: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
    };
    const slotRect = slot.getBoundingClientRect();
    const measuredHeight = tooltipRef.current?.offsetHeight ?? 0;
    const measuredWidth = tooltipRef.current?.offsetWidth ?? 0;
    const tooltipHeight = measuredHeight > 0 ? measuredHeight : 92;
    const tooltipWidth = measuredWidth > 0 ? measuredWidth : 224;

    const spaceAbove = slotRect.top - bounds.top;
    const spaceBelow = bounds.bottom - slotRect.bottom;
    // 默认向上弹出以避免撑高滚动容器；仅在上方空间不足且下方更宽裕时向下翻折
    const vertical: TooltipPlacement["vertical"] =
      spaceAbove < tooltipHeight + 16 && spaceBelow > spaceAbove ? "bottom" : "top";

    const overhang = Math.max(0, (tooltipWidth - slotRect.width) / 2);
    let horizontal: TooltipPlacement["horizontal"] = "center";
    if (slotRect.right + overhang > bounds.right - 8) {
      horizontal = "right";
    } else if (slotRect.left - overhang < bounds.left + 8) {
      horizontal = "left";
    }

    setPlacement((prev) =>
      prev.vertical === vertical && prev.horizontal === horizontal
        ? prev
        : { vertical, horizontal }
    );
  }, []);

  const tooltipId = `pet-card-intro-${pet.id}`;

  return (
    <div
      ref={slotRef}
      className="pet-gallery-card-slot"
      style={cardStyle}
      onMouseEnter={updateTooltipPlacement}
      onFocus={updateTooltipPlacement}
    >
      <div
        role="button"
        tabIndex={0}
        className={`pet-gallery-card ${selected ? "is-selected" : ""}`}
        aria-pressed={selected}
        aria-describedby={tooltipId}
        onClick={() => onSelectPet(pet.id)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) {
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelectPet(pet.id);
          }
        }}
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
          <p className="pet-gallery-card-tagline">{pet.tagline}</p>
          {pet.tags.length > 0 && <PetCardTags tags={pet.tags} />}
        </div>
      </div>

      {/* 完整角色简介浮层置于卡片外部插槽，避免被卡片 overflow: hidden 裁切 */}
      <div
        ref={tooltipRef}
        id={tooltipId}
        role="tooltip"
        className={`pet-gallery-card-tooltip is-placement-${placement.vertical} is-align-${placement.horizontal}`}
      >
        <div className="pet-gallery-card-tooltip-head">
          <span className="pet-gallery-card-tooltip-name">{pet.name}</span>
          <span className="pet-gallery-category-badge">{category.name}</span>
        </div>
        <p className="pet-gallery-card-tooltip-tagline">{pet.tagline}</p>
      </div>
    </div>
  );
}

/** 独立「角色库」视图：支持作品分类筛选、首字母排序切换、分类折叠与实时搜索 */
export function PetGallery({
  currentPetId,
  flipHorizontal,
  onSelectPet,
}: PetGalleryProps) {
  const [selectedCategory, setSelectedCategory] = useState<"all" | PetCategoryId>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<PetCategoryId[]>(() =>
    readCollapsedCategories()
  );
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

  const collapsedCategorySet = useMemo(
    () => new Set(collapsedCategories),
    [collapsedCategories]
  );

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

  const handleToggleCategoryCollapsed = useCallback((categoryId: PetCategoryId) => {
    setCollapsedCategories((prev) => {
      const next = prev.includes(categoryId)
        ? prev.filter((id) => id !== categoryId)
        : [...prev, categoryId];
      persistCollapsedCategories(next);
      return next;
    });
  }, []);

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

  const renderCategoryGroup = (
    category: PetCategory,
    pets: readonly PetProfile[],
    showCollapsedHint: boolean
  ) => {
    const collapsed = collapsedCategorySet.has(category.id);
    const gridId = `pet-gallery-group-grid-${category.id}`;
    return (
      <section
        key={category.id}
        className={`pet-gallery-group${collapsed ? " is-collapsed" : ""}`}
        data-category-id={category.id}
      >
        <div className="pet-gallery-group-header">
          <CategoryHeaderMain
            title={category.name}
            countLabel={`${pets.length} 位`}
            description={category.description}
          />
          <button
            type="button"
            className={`pet-gallery-group-toggle${collapsed ? " is-collapsed" : ""}`}
            aria-expanded={!collapsed}
            aria-controls={gridId}
            title={collapsed ? `展开「${category.name}」角色` : `隐藏「${category.name}」角色`}
            onClick={() => handleToggleCategoryCollapsed(category.id)}
          >
            <ChevronIcon direction="down" size={14} />
            <span>{collapsed ? "展开" : "隐藏"}</span>
          </button>
        </div>
        {!collapsed ? (
          <div id={gridId} className="pet-gallery-grid">
            {pets.map((pet) => (
              <PetGalleryCard
                key={pet.id}
                pet={pet}
                selected={pet.id === currentPetId}
                flipHorizontal={flipHorizontal}
                onSelectPet={onSelectPet}
              />
            ))}
          </div>
        ) : showCollapsedHint ? (
          <div className="pet-gallery-collapsed-hint">
            已隐藏「{category.name}」下的 {pets.length} 位角色
          </div>
        ) : null}
      </section>
    );
  };

  return (
    <div className="settings-section pet-gallery" data-setting-id="pet-selection">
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
          {currentProfile.tags.length > 0 && (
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
              <ChevronIcon direction="left" />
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
              <ChevronIcon direction="right" />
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
          {groupedNonEmptyCategories.map(({ category, pets }) =>
            renderCategoryGroup(category, pets, false)
          )}

          {upcomingCategories.length > 0 && (
            <section className="pet-gallery-upcoming" aria-label="即将入驻系列">
              <div className="pet-gallery-group-header">
                <CategoryHeaderMain
                  title="即将入驻系列"
                  countLabel={`${upcomingCategories.length} 个扩展位`}
                  description="已预留多作品扩展分类，后续版本更新角色后将在此自动展示"
                />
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
                    <ChevronIcon direction="left" />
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
                    <ChevronIcon direction="right" />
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
          {activeCategory && trimmedQuery.length === 0 ? (
            renderCategoryGroup(activeCategory, filteredPets, true)
          ) : (
            <div className="pet-gallery-grid">
              {filteredPets.map((pet) => (
                <PetGalleryCard
                  key={pet.id}
                  pet={pet}
                  selected={pet.id === currentPetId}
                  flipHorizontal={flipHorizontal}
                  onSelectPet={onSelectPet}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default PetGallery;
