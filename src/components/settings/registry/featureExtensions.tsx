import { useEffect, useMemo, useState, type ComponentType } from "react";
import type { PetFeatureDescriptor } from "../../../core/petFeatures";
import type {
  PetId,
  PixelFormCommandAction,
  PixelFormRuntimeState,
} from "../../../core/types";
import {
  emitPixelFormCommand,
  requestPixelFormRuntimeState,
  subscribePixelFormRuntimeState,
} from "../../../core/windowController";
import { ShortcutBindingRow } from "../panels/ShortcutsPanel";
import { SettingGroup, SettingRow } from "../primitives";
import { SHORTCUT_ITEMS } from "../shortcutItems";
import { useSettingsActions, useShortcutSettings } from "../store/SettingsContext";

/** 角色专属功能运行时扩展组件统一契约 */
export interface FeatureExtensionProps {
  descriptor: PetFeatureDescriptor;
  petId: PetId;
  petName: string;
  lockPosition: boolean;
  isPreviewMode: boolean;
  highlightedSettingId?: string | null;
  onNotify: (message: string) => void;
}

// 模块级缓存保存最近一次收到的像素形态运行态，避免在未收到对应角色首帧前误判为人形
let cachedPixelRuntimeState: PixelFormRuntimeState | null = null;

/** 读取已同步的像素形态运行态（未收到目标角色首帧前返回 null） */
export function getPixelFormRuntimeState(petId?: PetId): PixelFormRuntimeState | null {
  if (!cachedPixelRuntimeState) {
    return null;
  }
  if (petId && cachedPixelRuntimeState.petId !== petId) {
    return null;
  }
  return cachedPixelRuntimeState;
}

/** 「pixel-form」专属全局快捷键卡片 */
function PixelFormShortcutsGroup({
  highlightedSettingId = null,
}: {
  highlightedSettingId?: string | null;
}) {
  const shortcuts = useShortcutSettings();
  const { setActiveSection } = useSettingsActions();

  const pixelShortcutItems = useMemo(
    () => SHORTCUT_ITEMS.filter((item) => item.featureId === "pixel-form"),
    []
  );

  return (
    <SettingGroup
      title="专属快捷键"
      description="在任意窗口中按下全局组合键即可直接切换像素形态或控制起降，录制后会立即生效。"
      action={
        !shortcuts.enabled ? (
          <button
            type="button"
            className="settings-btn settings-btn-primary settings-btn-compact"
            onClick={() => setActiveSection("shortcuts")}
          >
            前往「快捷键」开启
          </button>
        ) : undefined
      }
    >
      {!shortcuts.enabled && (
        <div className="shortcut-disabled-banner" role="status">
          <span>
            全局快捷键总开关当前已关闭，需先前往「快捷键」页面开启总开关后方可录制与生效。
          </span>
          <button
            type="button"
            className="settings-btn settings-btn-ghost settings-btn-compact"
            onClick={() => setActiveSection("shortcuts")}
          >
            前往开启
          </button>
        </div>
      )}

      {pixelShortcutItems.map((item) => (
        <ShortcutBindingRow
          key={item.action}
          item={item}
          shortcuts={shortcuts}
          highlighted={highlightedSettingId === `shortcut-${item.action}`}
        />
      ))}
    </SettingGroup>
  );
}

/** 「pixel-form」实时控制卡片 */
function PixelFormControlGroup({
  petId,
  lockPosition,
  isPreviewMode,
  highlightedSettingId,
  onNotify,
}: Pick<
  FeatureExtensionProps,
  "petId" | "lockPosition" | "isPreviewMode" | "highlightedSettingId" | "onNotify"
>) {
  const [runtimeState, setRuntimeState] = useState<PixelFormRuntimeState | null>(() =>
    getPixelFormRuntimeState(petId)
  );

  useEffect(() => {
    if (isPreviewMode) {
      setRuntimeState(null);
      return;
    }

    setRuntimeState(getPixelFormRuntimeState(petId));

    let disposed = false;
    let unlisten: () => void = () => {};

    void subscribePixelFormRuntimeState((incoming) => {
      cachedPixelRuntimeState = incoming;
      if (!disposed) {
        setRuntimeState(incoming.petId === petId ? incoming : null);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
        void requestPixelFormRuntimeState();
      }
    });

    return () => {
      disposed = true;
      unlisten();
    };
  }, [isPreviewMode, petId]);

  const sendCommand = async (action: PixelFormCommandAction) => {
    const sent = await emitPixelFormCommand(action);
    if (!sent) {
      onNotify("仅桌面端可用：请在桌面应用中控制实时形态");
    }
  };

  if (isPreviewMode) {
    return (
      <SettingGroup
        title="实时控制"
        description="仅桌面端可用：浏览器预览模式下无法连接桌面宠物主窗口进行实时形态切换与起降。"
      >
        <SettingRow
          settingId="pixel-manual-form"
          label="手动切换形态"
          description="仅桌面端可用，启动桌面应用后可在此直接切换人形与像素形态"
          highlighted={highlightedSettingId === "pixel-manual-form"}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            仅桌面端可用
          </button>
        </SettingRow>
        <SettingRow
          settingId="pixel-manual-flight"
          label="手动控制飞行"
          description="仅桌面端可用，启动桌面应用后可在此控制像素形态起飞或降落"
          highlighted={highlightedSettingId === "pixel-manual-flight"}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            仅桌面端可用
          </button>
        </SettingRow>
      </SettingGroup>
    );
  }

  const synced = runtimeState !== null && runtimeState.petId === petId;
  if (!synced) {
    return (
      <SettingGroup
        title="实时控制"
        description="正在与桌面主窗口同步该角色的实时形态与飞行状态，收到首帧后即可操作。"
        action={
          <button
            type="button"
            className="settings-btn settings-btn-ghost settings-btn-compact"
            onClick={() => {
              void requestPixelFormRuntimeState();
            }}
          >
            重新同步
          </button>
        }
      >
        <SettingRow
          settingId="pixel-manual-form"
          label="手动切换形态"
          description="正在同步实时状态，暂未收到主窗口匹配角色的形态帧"
          highlighted={highlightedSettingId === "pixel-manual-form"}
          badge={<span className="settings-badge is-warning">正在同步实时状态</span>}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            正在同步…
          </button>
        </SettingRow>
        <SettingRow
          settingId="pixel-manual-flight"
          label="手动控制飞行"
          description="正在同步实时状态，收到当前形态后再解锁飞行控制"
          highlighted={highlightedSettingId === "pixel-manual-flight"}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            正在同步…
          </button>
        </SettingRow>
      </SettingGroup>
    );
  }

  const isTransitioning = runtimeState.formPhase !== "none";
  const isPixel = runtimeState.form === "pixel";
  const isFlying = runtimeState.flying;

  const statusBadge = isTransitioning ? (
    <span className="settings-badge is-warning">形态过渡中</span>
  ) : isFlying ? (
    <span className="settings-badge is-accent">像素飞行中</span>
  ) : isPixel ? (
    <span className="settings-badge is-accent">像素待机</span>
  ) : (
    <span className="settings-badge">人形形态</span>
  );

  return (
    <SettingGroup title="实时控制" action={statusBadge}>
      <SettingRow
        settingId="pixel-manual-form"
        label="手动切换形态"
        description={
          isTransitioning
            ? "正在播放形态过渡动画，请稍候…"
            : `当前处于${isPixel ? "像素小人" : "人形"}形态；也可通过右键菜单，或对宠物按鼠标中键 / Alt+左键切换`
        }
        highlighted={highlightedSettingId === "pixel-manual-form"}
      >
        <button
          type="button"
          className={`settings-btn ${isPixel ? "" : "settings-btn-primary"}`}
          disabled={isTransitioning}
          onClick={() => {
            void sendCommand("toggleForm");
          }}
        >
          {isTransitioning ? "切换中…" : isPixel ? "恢复人形" : "切换为像素形态"}
        </button>
      </SettingRow>

      <SettingRow
        settingId="pixel-manual-flight"
        label="手动控制飞行"
        description={
          !isPixel
            ? "需先切换到像素形态后才可控制飞行（也可在像素形态下通过右键菜单触发）"
            : !isFlying && lockPosition
              ? "当前已开启「锁定桌面位置」，请先解除位置锁定后再起飞"
              : isFlying
                ? "正在桌面巡航飞行中，可随时手动降落回像素待机"
                : "当前处于像素待机状态，可立即起飞在桌面巡航"
        }
        highlighted={highlightedSettingId === "pixel-manual-flight"}
      >
        <button
          type="button"
          className="settings-btn"
          disabled={isTransitioning || !isPixel || (!isFlying && lockPosition)}
          onClick={() => {
            void sendCommand("toggleFlight");
          }}
        >
          {isFlying ? "降落回待机" : "立即起飞"}
        </button>
      </SettingRow>
    </SettingGroup>
  );
}

/** 「pixel-form」运行时控制与专属快捷键扩展组合（紧跟在基础设置卡片下方） */
function PixelFormRuntimeExtension(props: FeatureExtensionProps) {
  return (
    <>
      <PixelFormControlGroup
        petId={props.petId}
        lockPosition={props.lockPosition}
        isPreviewMode={props.isPreviewMode}
        highlightedSettingId={props.highlightedSettingId}
        onNotify={props.onNotify}
      />
      <PixelFormShortcutsGroup highlightedSettingId={props.highlightedSettingId} />
    </>
  );
}

const FEATURE_EXTENSION_MAP: Record<string, ComponentType<FeatureExtensionProps>> = {
  "pixel-form": PixelFormRuntimeExtension,
};

/** 按功能标识读取对应的运行时扩展卡片组件 */
export function getFeatureExtension(
  featureId: string
): ComponentType<FeatureExtensionProps> | null {
  return FEATURE_EXTENSION_MAP[featureId] ?? null;
}
