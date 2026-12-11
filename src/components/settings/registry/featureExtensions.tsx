import { useEffect, useMemo, useState, type ComponentType } from "react";
import { formatCountdownClock } from "../../../core/frostBell";
import type { PetFeatureDescriptor } from "../../../core/petFeatures";
import type {
  FrostBellCommandAction,
  FrostBellRuntimeState,
  PetId,
  PixelFormCommandAction,
  PixelFormRuntimeState,
} from "../../../core/types";
import {
  emitFrostBellCommand,
  emitPixelFormCommand,
  requestFrostBellRuntimeState,
  requestPixelFormRuntimeState,
  subscribeFrostBellRuntimeState,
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
// 模块级缓存保存最近一次收到的绯雪「铃音祈福」运行态
let cachedFrostBellRuntimeState: FrostBellRuntimeState | null = null;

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

/** 读取已同步的「铃音祈福」运行态（未收到目标角色首帧前返回 null） */
export function getFrostBellRuntimeState(petId?: PetId): FrostBellRuntimeState | null {
  if (!cachedFrostBellRuntimeState) {
    return null;
  }
  if (petId && cachedFrostBellRuntimeState.petId !== petId) {
    return null;
  }
  return cachedFrostBellRuntimeState;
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
      description="在任意窗口按下组合键即可切换形态或控制起降，录制后立即生效"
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
            全局快捷键总开关已关闭，开启后方可录制与生效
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
        description="仅桌面端可用：预览模式下无法联动主窗口"
      >
        <SettingRow
          settingId="pixel-manual-form"
          label="手动切换形态"
          description="仅桌面端可用，桌面应用内可直接切换形态"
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
          description="仅桌面端可用，桌面应用内可控制起飞或降落"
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
        description="正在同步桌面主窗口形态与飞行状态"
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
          description="正在同步主窗口实时形态"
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
          description="同步完成后可控制飞行"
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
            ? "正在播放形态过渡动画…"
            : `当前为${isPixel ? "像素" : "人形"}形态；也可通过右键菜单、中键或 Alt+左键切换`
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
            ? "需先切换至像素形态后才可控制飞行"
            : !isFlying && lockPosition
              ? "当前已锁定桌面位置，解除后方可起飞"
              : isFlying
                ? "像素巡航飞行中，可随时手动降落"
                : "像素待机中，可立即起飞巡航"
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

/** 「frost-bell」专属全局快捷键卡片 */
function FrostBellShortcutsGroup({
  highlightedSettingId = null,
}: {
  highlightedSettingId?: string | null;
}) {
  const shortcuts = useShortcutSettings();
  const { setActiveSection } = useSettingsActions();

  const bellShortcutItems = useMemo(
    () => SHORTCUT_ITEMS.filter((item) => item.featureId === "frost-bell"),
    []
  );

  return (
    <SettingGroup
      title="专属快捷键"
      description="在任意窗口按下组合键即可摇铃求符或开关凝霜守望，录制后立即生效"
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
          <span>全局快捷键总开关已关闭，开启后方可录制与生效</span>
          <button
            type="button"
            className="settings-btn settings-btn-ghost settings-btn-compact"
            onClick={() => setActiveSection("shortcuts")}
          >
            前往开启
          </button>
        </div>
      )}

      {bellShortcutItems.map((item) => (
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

/** 「frost-bell」实时祈福与凝霜守望控制卡片 */
function FrostBellControlGroup({
  petId,
  isPreviewMode,
  highlightedSettingId,
  onNotify,
}: Pick<
  FeatureExtensionProps,
  "petId" | "isPreviewMode" | "highlightedSettingId" | "onNotify"
>) {
  const [runtimeState, setRuntimeState] = useState<FrostBellRuntimeState | null>(() =>
    getFrostBellRuntimeState(petId)
  );

  useEffect(() => {
    if (isPreviewMode) {
      setRuntimeState(null);
      return;
    }

    setRuntimeState(getFrostBellRuntimeState(petId));

    let disposed = false;
    let unlisten: () => void = () => {};

    void subscribeFrostBellRuntimeState((incoming) => {
      cachedFrostBellRuntimeState = incoming;
      if (!disposed) {
        setRuntimeState(incoming.petId === petId ? incoming : null);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
        void requestFrostBellRuntimeState();
      }
    });

    return () => {
      disposed = true;
      unlisten();
    };
  }, [isPreviewMode, petId]);

  const sendCommand = async (action: FrostBellCommandAction) => {
    const sent = await emitFrostBellCommand(action);
    if (!sent) {
      onNotify("仅桌面端可用：请在桌面应用中触发铃音祈福或凝霜守望");
    }
  };

  if (isPreviewMode) {
    return (
      <SettingGroup
        title="实时祈福与守望"
        description="仅桌面端可用：预览模式下无法联动主窗口"
      >
        <SettingRow
          settingId="frost-bell-manual-ring"
          label="摇铃求取护符"
          description="仅桌面端可用，桌面应用内可由绯雪摇响右腕「铃」求取今日护符"
          highlighted={highlightedSettingId === "frost-bell-manual-ring"}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            仅桌面端可用
          </button>
        </SettingRow>
        <SettingRow
          settingId="frost-bell-manual-focus"
          label="凝霜守望计时"
          description="仅桌面端可用，桌面应用内可开启或结束守望倒计时"
          highlighted={highlightedSettingId === "frost-bell-manual-focus"}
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
        title="实时祈福与守望"
        description="正在同步桌面主窗口「铃音祈福」运行状态"
        action={
          <button
            type="button"
            className="settings-btn settings-btn-ghost settings-btn-compact"
            onClick={() => {
              void requestFrostBellRuntimeState();
            }}
          >
            重新同步
          </button>
        }
      >
        <SettingRow
          settingId="frost-bell-manual-ring"
          label="摇铃求取护符"
          description="正在同步主窗口实时状态"
          highlighted={highlightedSettingId === "frost-bell-manual-ring"}
          badge={<span className="settings-badge is-warning">正在同步实时状态</span>}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            正在同步…
          </button>
        </SettingRow>
        <SettingRow
          settingId="frost-bell-manual-focus"
          label="凝霜守望计时"
          description="同步完成后可控制凝霜守望"
          highlighted={highlightedSettingId === "frost-bell-manual-focus"}
          disabled
        >
          <button type="button" className="settings-btn" disabled>
            正在同步…
          </button>
        </SettingRow>
      </SettingGroup>
    );
  }

  const { ritualActive, focusActive, focusRemainingSeconds, todayRecord, completedFocusCount } =
    runtimeState;
  const countdownText = formatCountdownClock(focusRemainingSeconds);

  const statusBadge = ritualActive ? (
    <span className="settings-badge is-accent">祈福中</span>
  ) : focusActive ? (
    <span className="settings-badge is-accent">守望中 {countdownText}</span>
  ) : todayRecord ? (
    <span className="settings-badge is-success">今日已求符</span>
  ) : (
    <span className="settings-badge">待机守望</span>
  );

  return (
    <SettingGroup title="实时祈福与守望" action={statusBadge}>
      <div className="frost-talisman-card" aria-live="polite">
        {todayRecord ? (
          <>
            <div className="frost-talisman-head">
              <span className="frost-talisman-title">{todayRecord.talisman.title}</span>
              <span className="frost-talisman-meta">
                <span className="settings-badge is-accent">{todayRecord.talisman.rank}</span>
                <span className="settings-badge">{todayRecord.talisman.categoryLabel}</span>
              </span>
            </div>
            <p className="frost-talisman-blessing">{todayRecord.talisman.blessing}</p>
            <div className="frost-talisman-hint">
              <span>宜：{todayRecord.talisman.hint}</span>
              <span>今日第 {todayRecord.drawCount} 签</span>
            </div>
          </>
        ) : (
          <div className="frost-talisman-empty">
            今日尚未求取护符。点击右侧「摇铃求符」、对绯雪按中键或 Alt+左键即可开启一签。
          </div>
        )}
      </div>

      <SettingRow
        settingId="frost-bell-manual-ring"
        label="摇铃求取护符"
        description="轻摇岁主遗物「铃」抽取护符签文；也可通过右键菜单、中键或 Alt+左键触发"
        highlighted={highlightedSettingId === "frost-bell-manual-ring"}
      >
        <button
          type="button"
          className="settings-btn settings-btn-primary"
          disabled={ritualActive}
          onClick={() => {
            void sendCommand("ringBell");
          }}
        >
          {ritualActive ? "摇铃祈福中…" : todayRecord ? "重新求符" : "摇铃求符"}
        </button>
      </SettingRow>

      <SettingRow
        settingId="frost-bell-manual-focus"
        label="凝霜守望计时"
        description={
          focusActive
            ? `守望倒计时进行中（剩余 ${countdownText}），到期将轻响神铃并送上护符`
            : completedFocusCount > 0
              ? `本次启动已完成 ${completedFocusCount} 轮凝霜守望，可随时再启一轮`
              : "开启后绯雪会在桌面伴随霜樱光效与迷你计时胶囊静候完成"
        }
        highlighted={highlightedSettingId === "frost-bell-manual-focus"}
      >
        <button
          type="button"
          className={`settings-btn ${focusActive ? "" : "settings-btn-primary"}`}
          onClick={() => {
            void sendCommand("toggleFocus");
          }}
        >
          {focusActive ? "结束守望" : "开启凝霜守望"}
        </button>
      </SettingRow>
    </SettingGroup>
  );
}

/** 「frost-bell」运行时控制与专属快捷键扩展组合 */
function FrostBellRuntimeExtension(props: FeatureExtensionProps) {
  return (
    <>
      <FrostBellControlGroup
        petId={props.petId}
        isPreviewMode={props.isPreviewMode}
        highlightedSettingId={props.highlightedSettingId}
        onNotify={props.onNotify}
      />
      <FrostBellShortcutsGroup highlightedSettingId={props.highlightedSettingId} />
    </>
  );
}

const FEATURE_EXTENSION_MAP: Record<string, ComponentType<FeatureExtensionProps>> = {
  "pixel-form": PixelFormRuntimeExtension,
  "frost-bell": FrostBellRuntimeExtension,
};

/** 按功能标识读取对应的运行时扩展卡片组件 */
export function getFeatureExtension(
  featureId: string
): ComponentType<FeatureExtensionProps> | null {
  return FEATURE_EXTENSION_MAP[featureId] ?? null;
}
