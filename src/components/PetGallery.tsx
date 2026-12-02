import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
} from "react";
import {
  PET_CATEGORIES,
  PET_LIST,
  getCategoryCounts,
  getPetCategory,
  getPetProfile,
  searchPets,
} from "../core/petRegistry";
import type { PetCategoryId, PetId, PetProfile } from "../core/types";

interface PetGalleryProps {
  currentPetId: PetId;
  flipHorizontal: boolean;
  onSelectPet: (petId: PetId) => void;
}

/** 独立「角色库」视图：支持作品分类筛选、实时搜索与角色切换 */
export function PetGallery({
  currentPetId,
  flipHorizontal,
  onSelectPet,
}: PetGalleryProps) {
  const [selectedCategory, setSelectedCategory] = useState<"all" | PetCategoryId>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [filterOverflow, setFilterOverflow] = useState({ left: false, right: false });

  const filtersRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const updateFilterOverflow = useCallback(() => {
    const el = filtersRef.current;
    if (!el) {
      return;
    }
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setFilterOverflow((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, []);

  // 监听分类栏尺寸变化，更新左右溢出渐变提示，并将竖向滚轮映射为横向滑动
  useEffect(() => {
    const el = filtersRef.current;
    if (!el) {
      return;
    }
    updateFilterOverflow();

    const handleWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && el.scrollWidth > el.clientWidth) {
        event.preventDefault();
        el.scrollLeft += event.deltaY;
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    window.addEventListener("resize", updateFilterOverflow);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        updateFilterOverflow();
      });
      observer.observe(el);
    }

    return () => {
      el.removeEventListener("wheel", handleWheel);
      window.removeEventListener("resize", updateFilterOverflow);
      observer?.disconnect();
    };
  }, [updateFilterOverflow]);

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

  const trimmedQuery = searchQuery.trim();
  const filteredPets = useMemo(
    () =>
      searchPets(
        trimmedQuery,
        selectedCategory === "all" ? undefined : selectedCategory
      ),
    [selectedCategory, trimmedQuery]
  );

  // 全部视图（无搜索词）下按分类拆分已有角色与预留空分类
  const groupedNonEmptyCategories = useMemo(
    () =>
      PET_CATEGORIES.map((category) => ({
        category,
        pets: PET_LIST.filter((pet) => pet.categoryId === category.id),
      })).filter((group) => group.pets.length > 0),
    []
  );

  const upcomingCategories = useMemo(
    () => PET_CATEGORIES.filter((category) => (categoryCounts[category.id] ?? 0) === 0),
    [categoryCounts]
  );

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
            <span className="pet-gallery-card-name">{pet.name}</span>
            {selected && <span className="pet-gallery-card-badge">当前</span>}
          </div>
          <div className="pet-gallery-card-meta">
            <span className="pet-gallery-category-badge">{category.name}</span>
          </div>
          <p className="pet-gallery-card-tagline">{pet.tagline}</p>
          {pet.tags.length > 0 && (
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
            <strong className="pet-gallery-current-name">{currentProfile.name}</strong>
            <span className="pet-gallery-category-badge is-accent">
              {currentCategory.name}
            </span>
          </div>
          <p className="pet-gallery-current-tagline">{currentProfile.tagline}</p>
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
          className={[
            "pet-gallery-filters-wrap",
            filterOverflow.left ? "has-overflow-left" : "",
            filterOverflow.right ? "has-overflow-right" : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <div
            ref={filtersRef}
            className="pet-gallery-filters"
            role="group"
            aria-label="按作品分类筛选角色"
            onScroll={updateFilterOverflow}
          >
            <button
              type="button"
              aria-pressed={selectedCategory === "all"}
              className={`pet-gallery-filter-btn ${selectedCategory === "all" ? "is-active" : ""}`}
              onClick={() => setSelectedCategory("all")}
            >
              <span>全部</span>
              <span className="pet-gallery-filter-count">
                {categoryCounts.all ?? PET_LIST.length}
              </span>
            </button>
            {PET_CATEGORIES.map((category) => {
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
                  onClick={() => setSelectedCategory(category.id)}
                >
                  <span>{category.name}</span>
                  <span className="pet-gallery-filter-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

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

      {/* 主展示区：按全部/特定分类/搜索空结果切换 */}
      {selectedCategory === "all" && trimmedQuery.length === 0 ? (
        <div className="pet-gallery-grouped-list">
          {groupedNonEmptyCategories.map(({ category, pets }) => (
            <section key={category.id} className="pet-gallery-group">
              <div className="pet-gallery-group-header">
                <div className="pet-gallery-group-title-wrap">
                  <h2 className="pet-gallery-group-title">{category.name}</h2>
                  <span className="pet-gallery-group-count">{pets.length} 位</span>
                </div>
                <p className="pet-gallery-group-desc">{category.description}</p>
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
                  <h2 className="pet-gallery-group-title">即将入驻系列</h2>
                  <span className="pet-gallery-group-count">
                    {upcomingCategories.length} 个扩展位
                  </span>
                </div>
                <p className="pet-gallery-group-desc">
                  已预留多作品扩展分类，后续版本更新角色后将在此自动展示
                </p>
              </div>
              <div className="pet-gallery-upcoming-grid">
                {upcomingCategories.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    className="pet-gallery-upcoming-card"
                    onClick={() => setSelectedCategory(category.id)}
                  >
                    <div className="pet-gallery-upcoming-head">
                      <span className="pet-gallery-upcoming-name">{category.name}</span>
                      <span className="pet-gallery-upcoming-badge">待入驻</span>
                    </div>
                    <p className="pet-gallery-upcoming-desc">{category.description}</p>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : isSelectedCategoryEmpty && trimmedQuery.length === 0 && activeCategory ? (
        <div className="pet-gallery-empty-state">
          <div className="pet-gallery-empty-badge">{activeCategory.name}</div>
          <h2 className="pet-gallery-empty-title">该系列角色正在筹备中</h2>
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
          <h2 className="pet-gallery-empty-title">没有找到匹配的角色</h2>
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
                <h2 className="pet-gallery-group-title">{activeCategory.name}</h2>
                <span className="pet-gallery-group-count">
                  {filteredPets.length} 位
                </span>
              </div>
              <p className="pet-gallery-group-desc">{activeCategory.description}</p>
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
