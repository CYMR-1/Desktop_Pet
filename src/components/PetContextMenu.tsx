import { forwardRef, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  resolveMenuPosition,
  resolveStandaloneMenuPosition,
  type MenuAnchorRect,
  type MenuPanelSide,
} from "../core/menuLayout";
import {
  PET_CATEGORIES,
  getCategoryCounts,
  getPetProfile,
  getPetsByCategory,
} from "../core/petRegistry";
import type { PetCategoryId, PetForm, PetFormPhase, PetId } from "../core/types";

interface PetContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  /** 是否运行在独立菜单弹窗中（启用按弹窗视口左右对齐与独立边距定位） */
  standaloneWindow?: boolean;
  /** 独立菜单弹窗当前视口宽度（缺省读取 `window.innerWidth`） */
  viewportWidth?: number;
  /** 独立菜单弹窗当前视口高度（缺省读取 `window.innerHeight`） */
  viewportHeight?: number;
  /** 后端为菜单腾出的面板所在侧；`none` 表示空间不足、按光标位置显示 */
  panelSide: MenuPanelSide;
  /** 面板横向净空（逻辑像素） */
  panelWidth: number;
  /** 读取角色当前可见轮廓（窗口内逻辑像素），用于让菜单紧贴角色摆放 */
  getPetRect: () => MenuAnchorRect | null;
  currentPetId: PetId;
  alwaysOnTop: boolean;
  passthroughLocked: boolean;
  lockPosition: boolean;
  autoWalkEnabled: boolean;
  llmEnabled: boolean;
  /** 当前角色是否支持像素形态（决定是否展示像素形态控制项） */
  supportsPixelForm?: boolean;
  pixelForm?: PetForm;
  pixelFormPhase?: PetFormPhase;
  pixelFlying?: boolean;
  onTogglePixelForm?: () => void;
  onTogglePixelFlight?: () => void;
  /** 当前角色是否支持「铃音祈福」（绯雪专属） */
  supportsFrostBell?: boolean;
  frostRitualActive?: boolean;
  frostFocusActive?: boolean;
  frostFocusMinutes?: number;
  frostFocusRemainingText?: string;
  onRingFrostBell?: () => void;
  onToggleFrostFocus?: () => void;
  /** 通用单一活跃桌面倒计时状态与控制 */
  countdownActive?: boolean;
  countdownRemainingText?: string;
  countdownNote?: string;
  onStartCountdown?: (minutes: number) => void;
  onCancelCountdown?: () => void;
  onOpenRemindersSettings?: () => void;
  onSwitchPet: (petId: PetId) => void;
  onToggleAlwaysOnTop: () => void;
  onTogglePassthrough: () => void;
  onToggleLockPosition: () => void;
  onToggleAutoWalk: () => void;
  onResetPosition: () => void;
  onOpenChat: () => void;
  onOpenBubbleChat: () => void;
  onOpenPetLibrary: () => void;
  onOpenSettings: () => void;
  onHidePet: () => void;
  onExitApp: () => void;
  onLayoutAdjusted?: () => void;
  onClose: () => void;
}

type MenuView = "main" | "pets" | "countdown";

const MENU_ESTIMATED_WIDTH = 176;
const MENU_ESTIMATED_HEIGHT = 384;
const COUNTDOWN_PRESET_MINUTES = [5, 15, 25] as const;

/** 以当前视口尺寸调用纯定位函数（区分独立弹窗与主窗口内联降级模式） */
function computeMenuPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  panelSide: MenuPanelSide,
  panelWidth: number,
  petRect: MenuAnchorRect | null,
  standaloneWindow: boolean,
  viewportWidth: number,
  viewportHeight: number
): { left: number; top: number } {
  if (standaloneWindow) {
    return resolveStandaloneMenuPosition({
      cursorY: y,
      width,
      height,
      viewportWidth,
      viewportHeight,
      panelSide,
    });
  }
  return resolveMenuPosition({
    cursorX: x,
    cursorY: y,
    width,
    height,
    viewportWidth,
    viewportHeight,
    panelSide,
    panelWidth,
    petRect,
  });
}

/** 宠物右键控制菜单（支持主视图与紧凑分类切换角色子视图） */
export const PetContextMenu = forwardRef<HTMLDivElement, PetContextMenuProps>(
  function PetContextMenu(
    {
      open,
      x,
      y,
      standaloneWindow = false,
      viewportWidth,
      viewportHeight,
      panelSide,
      panelWidth,
      getPetRect,
      currentPetId,
      alwaysOnTop,
      passthroughLocked,
      lockPosition,
      autoWalkEnabled,
      llmEnabled,
      supportsPixelForm = false,
      pixelForm = "human",
      pixelFormPhase = "none",
      pixelFlying = false,
      onTogglePixelForm,
      onTogglePixelFlight,
      supportsFrostBell = false,
      frostRitualActive = false,
      frostFocusActive = false,
      frostFocusMinutes = 25,
      frostFocusRemainingText = "",
      onRingFrostBell,
      onToggleFrostFocus,
      countdownActive = false,
      countdownRemainingText = "",
      countdownNote = "",
      onStartCountdown,
      onCancelCountdown,
      onOpenRemindersSettings,
      onSwitchPet,
      onToggleAlwaysOnTop,
      onTogglePassthrough,
      onToggleLockPosition,
      onToggleAutoWalk,
      onResetPosition,
      onOpenChat,
      onOpenBubbleChat,
      onOpenPetLibrary,
      onOpenSettings,
      onHidePet,
      onExitApp,
      onLayoutAdjusted,
      onClose,
    },
    ref
  ) {
    const localMenuRef = useRef<HTMLDivElement | null>(null);
    const prevOpenRef = useRef(open);
    const [view, setView] = useState<MenuView>("main");
    const [selectedCategory, setSelectedCategory] = useState<"all" | PetCategoryId>("all");
    const [measuredPos, setMeasuredPos] = useState<{
      x: number;
      y: number;
      view: MenuView;
      selectedCategory: "all" | PetCategoryId;
      side: MenuPanelSide;
      panelWidth: number;
      standaloneWindow: boolean;
      viewportWidth: number;
      viewportHeight: number;
      left: number;
      top: number;
    } | null>(null);

    const setMenuRefs = useCallback(
      (node: HTMLDivElement | null) => {
        localMenuRef.current = node;
        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      },
      [ref]
    );

    const currentProfile = getPetProfile(currentPetId);
    const categoryCounts = useMemo(() => getCategoryCounts(), []);
    // 紧凑右键子视图仅展示已有角色的分类，避免空分类占用有限高度
    const nonEmptyCategories = useMemo(
      () => PET_CATEGORIES.filter((category) => (categoryCounts[category.id] ?? 0) > 0),
      [categoryCounts]
    );
    const visiblePets = useMemo(
      () => getPetsByCategory(selectedCategory === "all" ? undefined : selectedCategory),
      [selectedCategory]
    );

    // 每次菜单重新打开（false -> true）自动复位回主视图与全部分类
    useLayoutEffect(() => {
      if (open && !prevOpenRef.current) {
        setView("main");
        setSelectedCategory("all");
      } else if (!open && prevOpenRef.current) {
        setView("main");
        setSelectedCategory("all");
      }
      prevOpenRef.current = open;
    }, [open]);

    const effectiveViewportWidth =
      viewportWidth ?? (typeof window !== "undefined" ? window.innerWidth : 0);
    const effectiveViewportHeight =
      viewportHeight ?? (typeof window !== "undefined" ? window.innerHeight : 0);

    const estimatedPos = computeMenuPosition(
      x,
      y,
      MENU_ESTIMATED_WIDTH,
      MENU_ESTIMATED_HEIGHT,
      panelSide,
      panelWidth,
      standaloneWindow ? null : getPetRect(),
      standaloneWindow,
      effectiveViewportWidth,
      effectiveViewportHeight
    );
    const displayPos =
      measuredPos &&
      measuredPos.x === x &&
      measuredPos.y === y &&
      measuredPos.side === panelSide &&
      measuredPos.panelWidth === panelWidth &&
      measuredPos.standaloneWindow === standaloneWindow &&
      measuredPos.viewportWidth === effectiveViewportWidth &&
      measuredPos.viewportHeight === effectiveViewportHeight
        ? { left: measuredPos.left, top: measuredPos.top }
        : estimatedPos;

    // 挂载及切换视图/分类后用真实 DOM 尺寸重新夹紧定位，防止被窗口裁切
    useLayoutEffect(() => {
      if (!open) {
        return;
      }
      const node = localMenuRef.current;
      if (!node) {
        return;
      }
      const width = node.offsetWidth || MENU_ESTIMATED_WIDTH;
      const height = node.offsetHeight || MENU_ESTIMATED_HEIGHT;
      const next = computeMenuPosition(
        x,
        y,
        width,
        height,
        panelSide,
        panelWidth,
        standaloneWindow ? null : getPetRect(),
        standaloneWindow,
        effectiveViewportWidth,
        effectiveViewportHeight
      );
      setMeasuredPos((prev) => {
        if (
          prev &&
          prev.x === x &&
          prev.y === y &&
          prev.view === view &&
          prev.selectedCategory === selectedCategory &&
          prev.side === panelSide &&
          prev.panelWidth === panelWidth &&
          prev.standaloneWindow === standaloneWindow &&
          prev.viewportWidth === effectiveViewportWidth &&
          prev.viewportHeight === effectiveViewportHeight &&
          prev.left === next.left &&
          prev.top === next.top
        ) {
          return prev;
        }
        return {
          x,
          y,
          view,
          selectedCategory,
          side: panelSide,
          panelWidth,
          standaloneWindow,
          viewportWidth: effectiveViewportWidth,
          viewportHeight: effectiveViewportHeight,
          left: next.left,
          top: next.top,
        };
      });
    }, [
      open,
      x,
      y,
      view,
      selectedCategory,
      panelSide,
      panelWidth,
      standaloneWindow,
      effectiveViewportWidth,
      effectiveViewportHeight,
      getPetRect,
      supportsPixelForm,
      pixelForm,
      supportsFrostBell,
      frostFocusActive,
      countdownActive,
    ]);

    // 布局坐标或子视图变化后立即同步穿透热区
    useLayoutEffect(() => {
      if (!open) {
        return;
      }
      onLayoutAdjusted?.();
    }, [open, view, selectedCategory, displayPos.left, displayPos.top, onLayoutAdjusted]);

    if (!open) {
      return null;
    }

    return (
      <div
        ref={setMenuRefs}
        className={`context-menu ${view === "pets" ? "is-pet-picker" : ""}`}
        style={{ left: `${displayPos.left}px`, top: `${displayPos.top}px` }}
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
        role="menu"
      >
        {view === "main" ? (
          <>
            <button
              type="button"
              className="context-menu-item context-menu-pet-entry"
              onClick={() => setView("pets")}
              role="menuitem"
              aria-haspopup="menu"
            >
              <span>更换角色</span>
              <span className="context-menu-entry-right">
                <span className="context-menu-badge">{currentProfile.name}</span>
                <span className="context-menu-arrow" aria-hidden="true">
                  ▸
                </span>
              </span>
            </button>

            <div className="context-menu-divider" />

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onToggleAlwaysOnTop();
                onClose();
              }}
              role="menuitemcheckbox"
              aria-checked={alwaysOnTop}
            >
              <span>窗口置顶</span>
              <span className="context-menu-badge">{alwaysOnTop ? "开" : "关"}</span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onTogglePassthrough();
                onClose();
              }}
              role="menuitemcheckbox"
              aria-checked={passthroughLocked}
            >
              <span>锁定穿透</span>
              <span className="context-menu-badge">{passthroughLocked ? "开" : "关"}</span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onToggleLockPosition();
                onClose();
              }}
              role="menuitemcheckbox"
              aria-checked={lockPosition}
            >
              <span>锁定位置</span>
              <span className="context-menu-badge">{lockPosition ? "开" : "关"}</span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onToggleAutoWalk();
                onClose();
              }}
              role="menuitemcheckbox"
              aria-checked={autoWalkEnabled}
            >
              <span>自主漫步</span>
              <span className="context-menu-badge">{autoWalkEnabled ? "开" : "关"}</span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onResetPosition();
                onClose();
              }}
              role="menuitem"
            >
              <span>重置位置</span>
              <span className="context-menu-badge">右下角</span>
            </button>

            <div className="context-menu-divider" />

            {supportsPixelForm && (
              <>
                <button
                  type="button"
                  className="context-menu-item"
                  disabled={pixelFormPhase !== "none"}
                  onClick={() => {
                    onTogglePixelForm?.();
                    onClose();
                  }}
                  role="menuitem"
                >
                  <span>{pixelForm === "pixel" ? "恢复人形" : "切换像素形态"}</span>
                  <span className="context-menu-badge">
                    {pixelFormPhase !== "none" ? "切换中" : pixelForm === "pixel" ? "像素" : "人形"}
                  </span>
                </button>

                {pixelForm === "pixel" && (
                  <button
                    type="button"
                    className="context-menu-item"
                    disabled={pixelFormPhase !== "none" || (!pixelFlying && lockPosition)}
                    onClick={() => {
                      onTogglePixelFlight?.();
                      onClose();
                    }}
                    role="menuitem"
                  >
                    <span>{pixelFlying ? "像素降落" : "像素起飞"}</span>
                    <span className="context-menu-badge">
                      {pixelFlying ? "飞行中" : lockPosition ? "已锁定" : "待机"}
                    </span>
                  </button>
                )}

                <div className="context-menu-divider" />
              </>
            )}

            {supportsFrostBell && (
              <>
                <button
                  type="button"
                  className="context-menu-item"
                  disabled={frostRitualActive}
                  onClick={() => {
                    onRingFrostBell?.();
                    onClose();
                  }}
                  role="menuitem"
                >
                  <span>摇铃求取护符</span>
                  <span className="context-menu-badge">
                    {frostRitualActive ? "祈福中" : "未来之什一"}
                  </span>
                </button>

                <button
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    onToggleFrostFocus?.();
                    onClose();
                  }}
                  role="menuitem"
                >
                  <span>{frostFocusActive ? "结束凝霜守望" : "开启凝霜守望"}</span>
                  <span className="context-menu-badge">
                    {frostFocusActive ? frostFocusRemainingText : `${frostFocusMinutes}分钟`}
                  </span>
                </button>

                <div className="context-menu-divider" />
              </>
            )}

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onOpenChat();
                onClose();
              }}
              role="menuitem"
            >
              <span>AI 对话</span>
              <span className="context-menu-badge">{llmEnabled ? "对话" : "未启用"}</span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onOpenBubbleChat();
                onClose();
              }}
              role="menuitem"
            >
              <span>气泡聊天</span>
              <span className="context-menu-badge">{llmEnabled ? "气泡" : "未启用"}</span>
            </button>

            <button
              type="button"
              className="context-menu-item context-menu-pet-entry"
              onClick={() => setView("countdown")}
              role="menuitem"
              aria-haspopup="menu"
            >
              <span>倒计时提醒</span>
              <span className="context-menu-entry-right">
                <span className="context-menu-badge">
                  {countdownActive ? countdownRemainingText || "计时中" : "快捷"}
                </span>
                <span className="context-menu-arrow" aria-hidden="true">
                  ▸
                </span>
              </span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onOpenSettings();
                onClose();
              }}
              role="menuitem"
            >
              <span>设置</span>
              <span className="context-menu-badge">···</span>
            </button>

            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onHidePet();
                onClose();
              }}
              role="menuitem"
            >
              <span>隐藏到托盘</span>
            </button>

            <div className="context-menu-divider" />

            <button
              type="button"
              className="context-menu-item is-danger"
              onClick={() => {
                onExitApp();
                onClose();
              }}
              role="menuitem"
            >
              <span>退出程序</span>
            </button>
          </>
        ) : view === "countdown" ? (
          <>
            <div className="context-menu-subview-header">
              <button
                type="button"
                className="context-menu-back-btn"
                onClick={() => setView("main")}
              >
                ‹ 返回
              </button>
              <span className="context-menu-subview-title">倒计时提醒</span>
            </div>

            {countdownActive && (
              <>
                <button
                  type="button"
                  className="context-menu-item is-danger"
                  onClick={() => {
                    onCancelCountdown?.();
                    onClose();
                  }}
                  role="menuitem"
                >
                  <span>停止当前倒计时</span>
                  <span className="context-menu-badge">
                    {countdownRemainingText || countdownNote || "停止"}
                  </span>
                </button>
                <div className="context-menu-divider" />
              </>
            )}

            {COUNTDOWN_PRESET_MINUTES.map((minutes) => (
              <button
                key={minutes}
                type="button"
                className="context-menu-item"
                onClick={() => {
                  onStartCountdown?.(minutes);
                  onClose();
                }}
                role="menuitem"
              >
                <span>{minutes} 分钟倒计时</span>
                <span className="context-menu-badge">{minutes}m</span>
              </button>
            ))}

            <div className="context-menu-footer">
              <div className="context-menu-divider" />
              <button
                type="button"
                className="context-menu-item context-menu-library-btn"
                onClick={() => {
                  onOpenRemindersSettings?.();
                  onClose();
                }}
                role="menuitem"
              >
                <span>自定义与提醒设置...</span>
                <span className="context-menu-arrow" aria-hidden="true">
                  ▸
                </span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="context-menu-subview-header">
              <button
                type="button"
                className="context-menu-back-btn"
                onClick={() => setView("main")}
              >
                ‹ 返回
              </button>
              <span className="context-menu-subview-title">更换角色</span>
            </div>

            <div className="context-menu-pills" role="tablist" aria-label="角色分类筛选">
              <button
                type="button"
                role="tab"
                aria-selected={selectedCategory === "all"}
                className={`context-menu-pill ${selectedCategory === "all" ? "is-active" : ""}`}
                onClick={() => setSelectedCategory("all")}
              >
                全部
              </button>
              {nonEmptyCategories.map((category) => {
                const active = selectedCategory === category.id;
                return (
                  <button
                    key={category.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`context-menu-pill ${active ? "is-active" : ""}`}
                    onClick={() => setSelectedCategory(category.id)}
                  >
                    {category.name}
                  </button>
                );
              })}
            </div>

            <div className="context-menu-pet-list">
              {visiblePets.map((pet) => {
                const active = pet.id === currentPetId;
                return (
                  <button
                    key={pet.id}
                    type="button"
                    className={`context-menu-item context-menu-pet-item ${active ? "is-active" : ""}`}
                    onClick={() => {
                      onSwitchPet(pet.id);
                      onClose();
                    }}
                    role="menuitemradio"
                    aria-checked={active}
                  >
                    <span className="context-menu-pet-main">
                      <img
                        src={pet.assets.idle.src}
                        alt=""
                        className="context-menu-pet-thumb"
                        draggable={false}
                      />
                      <span className="context-menu-pet-name">{pet.name}</span>
                    </span>
                    <span className="context-menu-badge">{active ? "当前" : ""}</span>
                  </button>
                );
              })}
            </div>

            <div className="context-menu-footer">
              <div className="context-menu-divider" />
              <button
                type="button"
                className="context-menu-item context-menu-library-btn"
                onClick={() => {
                  onOpenPetLibrary();
                  onClose();
                }}
                role="menuitem"
              >
                <span>打开角色库...</span>
                <span className="context-menu-arrow" aria-hidden="true">
                  ▸
                </span>
              </button>
            </div>
          </>
        )}
      </div>
    );
  }
);
