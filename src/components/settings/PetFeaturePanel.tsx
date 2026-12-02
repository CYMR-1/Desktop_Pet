import type { PetFeatureDescriptor } from "../../core/petFeatures";
import { getPetFeatureValues } from "../../core/petFeatures";
import type {
  AppSettings,
  PixelFormCommandAction,
  PixelFormRuntimeState,
} from "../../core/types";

/**
 * 角色专属功能分区
 *
 * 这个分区的内容完全由 `PET_FEATURE_DESCRIPTORS` 与当前角色的设置切片驱动：
 * 开关列表与专属功能手动控制按钮一并集中在这里。
 */
export interface PetFeaturePanelProps {
  descriptor: PetFeatureDescriptor;
  /** 当前角色名，用于文案说明「这些设置属于谁」 */
  petName: string;
  settings: Pick<AppSettings, "petFeatures">;
  /** 是否锁定了桌面位置：锁定状态下禁止新起飞，但允许降落 */
  lockPosition?: boolean;
  /** 主窗口上报的当前角色像素形态运行态（用于实时同步按钮状态） */
  pixelRuntimeState?: PixelFormRuntimeState | null;
  onToggle: (featureId: string, key: string, nextValue: boolean) => void;
  onPixelFormCommand?: (action: PixelFormCommandAction) => void;
}

export function PetFeaturePanel({
  descriptor,
  petName,
  settings,
  lockPosition = false,
  pixelRuntimeState = null,
  onToggle,
  onPixelFormCommand,
}: PetFeaturePanelProps) {
  const values = getPetFeatureValues(settings, descriptor.id);
  const currentForm = pixelRuntimeState?.form ?? "human";
  const currentFormPhase = pixelRuntimeState?.formPhase ?? "none";
  const isTransitioning = currentFormPhase !== "none";
  const isPixel = currentForm === "pixel";
  const isFlying = Boolean(pixelRuntimeState?.flying);

  return (
    <div className="settings-section">
      <div className="settings-feature-banner" role="note">
        「{descriptor.label}」是 {petName} 独有的功能，
        相关设置只保存在该角色名下；切换到其它角色时此分区会自动隐藏。
      </div>
      {descriptor.items.map((item) => {
        const checked = values[item.key] === true;
        return (
          <div className="settings-row" key={item.key}>
            <div className="settings-row-info">
              <div className="settings-label">{item.label}</div>
              <div className="settings-desc">{item.description}</div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={item.label}
                className={`settings-switch ${checked ? "is-checked" : ""}`}
                onClick={() => {
                  onToggle(descriptor.id, item.key, !checked);
                }}
              >
                <span className="settings-switch-thumb" />
              </button>
            </div>
          </div>
        );
      })}

      {descriptor.id === "pixel-form" && (
        <>
          <div className="settings-feature-group-title">手动控制</div>

          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-label">手动切换形态</div>
              <div className="settings-desc">
                {isTransitioning
                  ? "正在播放形态过渡动画，请稍候…"
                  : `当前处于${isPixel ? "像素小人" : "人形"}形态；也可通过右键菜单，或对宠物按鼠标中键 / Alt+左键切换`}
              </div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className={`settings-btn ${isPixel ? "" : "settings-btn-primary"}`}
                disabled={isTransitioning}
                onClick={() => {
                  onPixelFormCommand?.("toggleForm");
                }}
              >
                {isTransitioning ? "切换中…" : isPixel ? "恢复人形" : "切换为像素形态"}
              </button>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-label">手动控制飞行</div>
              <div className="settings-desc">
                {!isPixel
                  ? "需先切换到像素形态后才可控制飞行（也可在像素形态下通过右键菜单触发）"
                  : !isFlying && lockPosition
                    ? "当前已开启「锁定位置」，请先解除位置锁定后再起飞"
                    : isFlying
                      ? "正在桌面巡航飞行中，可随时手动降落回像素待机"
                      : "当前处于像素待机状态，可立即起飞在桌面巡航"}
              </div>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="settings-btn"
                disabled={isTransitioning || !isPixel || (!isFlying && lockPosition)}
                onClick={() => {
                  onPixelFormCommand?.("toggleFlight");
                }}
              >
                {isFlying ? "降落回待机" : "立即起飞"}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}