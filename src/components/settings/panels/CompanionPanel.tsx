import { useEffect, useMemo, useState } from "react";
import {
  createEmptyPetCompanionStats,
  evaluateCompanionMilestones,
  getAllBonusLinesWithLockState,
  getCompanionBondProgress,
} from "../../../core/companion";
import type { CompanionProfile } from "../../../core/types";
import {
  getCompanionProfile,
  resetCompanionProfile,
  subscribeCompanionProfileChanged,
} from "../../../core/windowController";
import {
  InlineConfirmButton,
  SettingGroup,
  SettingRow,
  SettingSwitch,
} from "../primitives";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

export interface CompanionPanelProps {
  highlightedSettingId?: string | null;
}

const POOL_BADGE_LABELS: Record<"idle" | "pat" | "proactive", string> = {
  idle: "日常待机",
  pat: "温柔摸头",
  proactive: "主动关怀",
};

/** 「陪伴档案」工作区面板：展示当前角色的相伴数据、亲密等级、里程碑与解锁彩蛋台词 */
export function CompanionPanel({ highlightedSettingId = null }: CompanionPanelProps) {
  const { settings, currentPetProfile } = useSettingsState();
  const { updateSettings, showToast } = useSettingsActions();

  const [profile, setProfile] = useState<CompanionProfile>({
    schemaVersion: 1,
    pets: {},
  });
  const [resettingScope, setResettingScope] = useState<"pet" | "all" | null>(null);

  useEffect(() => {
    let cancelled = false;
    let unlisten: () => void = () => {};

    void getCompanionProfile()
      .then((snapshot) => {
        if (!cancelled) {
          setProfile(snapshot.profile);
        }
      })
      .catch(() => {
        // 读取失败保持空统计占位，不阻塞其余设置浏览
      });

    void subscribeCompanionProfileChanged((snapshot) => {
      if (!cancelled) {
        setProfile(snapshot.profile);
      }
    }).then((stop) => {
      if (cancelled) {
        stop();
      } else {
        unlisten = stop;
      }
    });

    return () => {
      cancelled = true;
      unlisten();
    };
  }, []);

  const stats = useMemo(
    () => profile.pets[currentPetProfile.id] ?? createEmptyPetCompanionStats(),
    [currentPetProfile.id, profile.pets]
  );

  const bond = useMemo(() => getCompanionBondProgress(stats), [stats]);
  const milestones = useMemo(() => evaluateCompanionMilestones(stats), [stats]);
  const bonusLines = useMemo(
    () => getAllBonusLinesWithLockState(currentPetProfile.id, bond.level),
    [bond.level, currentPetProfile.id]
  );

  const handleResetPet = async () => {
    if (resettingScope) {
      return;
    }
    setResettingScope("pet");
    try {
      const next = await resetCompanionProfile(currentPetProfile.id);
      setProfile(next.profile);
      showToast(`已清空「${currentPetProfile.name}」的陪伴档案`);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      showToast(`清空失败：${msg}`);
    } finally {
      setResettingScope(null);
    }
  };

  const handleResetAll = async () => {
    if (resettingScope) {
      return;
    }
    setResettingScope("all");
    try {
      const next = await resetCompanionProfile(null);
      setProfile(next.profile);
      showToast("已清空全部角色的陪伴档案");
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      showToast(`清空失败：${msg}`);
    } finally {
      setResettingScope(null);
    }
  };

  return (
    <div className="settings-section">
      <div className="companion-hero-card">
        <div className="companion-hero-header">
          <div className="companion-avatar-box">
            <img
              src={currentPetProfile.assets.idle.src}
              alt={currentPetProfile.assets.idle.alt}
              draggable={false}
            />
          </div>
          <div className="companion-hero-info">
            <div className="companion-hero-title-row">
              <h2 className="companion-pet-name">{currentPetProfile.name}</h2>
              <span className="settings-badge is-accent">
                Lv.{bond.level} {bond.title}
              </span>
              <span className="settings-badge">{bond.points} 默契点</span>
            </div>
            <p className="companion-bond-summary">{bond.summary}</p>
          </div>
        </div>

        <div className="companion-progress-wrap">
          <div className="companion-progress-meta">
            <span>
              {bond.isMaxLevel
                ? "已达成最高亲密阶段"
                : `距离下一阶段（Lv.${bond.level + 1}）还差 ${bond.pointsToNext} 点`}
            </span>
            <span>{bond.progressPercent}%</span>
          </div>
          <div
            className="companion-progress-track"
            role="progressbar"
            aria-valuenow={bond.progressPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="陪伴亲密进度"
          >
            <div
              className="companion-progress-fill"
              style={{ width: `${bond.progressPercent}%` }}
            />
          </div>
        </div>

        <div className="companion-stats-grid">
          <div className="companion-stat-cell">
            <span className="companion-stat-value">{stats.activeDates.length} 天</span>
            <span className="companion-stat-label">累计相伴天数</span>
          </div>
          <div className="companion-stat-cell">
            <span className="companion-stat-value">{stats.interactionCount} 次</span>
            <span className="companion-stat-label">互动点击次数</span>
          </div>
          <div className="companion-stat-cell">
            <span className="companion-stat-value">{stats.patCount} 次</span>
            <span className="companion-stat-label">长按摸头次数</span>
          </div>
          <div className="companion-stat-cell">
            <span className="companion-stat-value">{stats.chatTurns} 轮</span>
            <span className="companion-stat-label">AI 对话轮数</span>
          </div>
          <div className="companion-stat-cell">
            <span className="companion-stat-value">{stats.focusCompletedCount} 次</span>
            <span className="companion-stat-label">专注 / 倒计时</span>
          </div>
          <div className="companion-stat-cell">
            <span className="companion-stat-value">{stats.totalCompanionMinutes} 分钟</span>
            <span className="companion-stat-label">累计陪伴时长</span>
          </div>
        </div>
      </div>

      <SettingGroup title="AI 语境融入">
        <SettingRow
          settingId="companion-bond-context"
          label="AI 对话融入亲密语境"
          description="开启后在对话请求中附带相伴天数与亲密阶段参考"
          highlighted={highlightedSettingId === "companion-bond-context"}
        >
          {({ descId }) => (
            <SettingSwitch
              label="AI 对话融入亲密语境"
              checked={settings.companion.aiBondContextEnabled}
              describedBy={descId}
              onChange={(next) =>
                updateSettings({
                  companion: { aiBondContextEnabled: next },
                })
              }
            />
          )}
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        title="成长里程碑"
        description={`记录「${currentPetProfile.name}」的 8 项陪伴印记`}
      >
        <div
          className="companion-milestones-grid"
          data-setting-id="companion-milestones"
        >
          {milestones.map((item) => (
            <div
              key={item.id}
              className={`companion-milestone-card ${item.unlocked ? "is-unlocked" : ""}`}
            >
              <div className="companion-milestone-meta">
                <div className="companion-milestone-title">{item.title}</div>
                <div className="companion-milestone-desc">{item.description}</div>
              </div>
              <span className={`settings-badge ${item.unlocked ? "is-success" : ""}`}>
                {item.progressText}
              </span>
            </div>
          ))}
        </div>
      </SettingGroup>

      <SettingGroup
        title="专属彩蛋台词册"
        description="随亲密等级解锁并融入日常、摸头与主动搭话台词池"
      >
        <div className="companion-bonus-list" data-setting-id="companion-bonus-lines">
          {bonusLines.map((entry) => (
            <div
              key={entry.id}
              className={`companion-bonus-item ${entry.unlocked ? "is-unlocked" : "is-locked"}`}
            >
              <span className={`settings-badge ${entry.unlocked ? "is-accent" : ""}`}>
                Lv.{entry.unlockLevel} · {POOL_BADGE_LABELS[entry.pool]}
              </span>
              <div className="companion-bonus-text">
                {entry.unlocked
                  ? entry.text
                  : `达到 Lv.${entry.unlockLevel} 解锁这句专属彩蛋台词`}
              </div>
            </div>
          ))}
        </div>
      </SettingGroup>

      <SettingGroup title="档案数据维护">
        <SettingRow
          settingId="companion-reset"
          label="清空陪伴档案"
          description="「恢复默认设置」不会清空档案；此处可单独重算"
          highlighted={highlightedSettingId === "companion-reset"}
        >
          <div className="companion-reset-actions">
            <InlineConfirmButton
              triggerLabel="清空当前角色"
              confirmPrompt={`清空${currentPetProfile.name}档案？`}
              confirmLabel="确认清空"
              loading={resettingScope === "pet"}
              disabled={resettingScope !== null}
              variant="default"
              onConfirm={handleResetPet}
            />
            <InlineConfirmButton
              triggerLabel="清空全部档案"
              confirmPrompt="清空所有角色档案？"
              confirmLabel="全部清空"
              loading={resettingScope === "all"}
              disabled={resettingScope !== null}
              variant="danger"
              onConfirm={handleResetAll}
            />
          </div>
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
