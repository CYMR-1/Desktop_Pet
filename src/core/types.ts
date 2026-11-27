/** 宠物唯一标识 */
export type PetId = "hutao" | "odette";

/** 宠物行为状态（与渲染层解耦，便于后续切换序列帧或 Live2D） */
export type PetState = "idle" | "walk" | "drag" | "happy" | "sleep" | "angry";

/** 单个状态的贴图资源配置 */
export interface PetAssetConfig {
  src: string;
  alt: string;
}

/** 单个宠物角色的完整档案与互动台词 */
export interface PetProfile {
  id: PetId;
  name: string;
  assets: Partial<Record<PetState, PetAssetConfig>> & {
    idle: PetAssetConfig;
  };
  lines: Record<PetState, string[]>;
}

/** 上报给 Rust 后端的交互热区（窗口内逻辑像素坐标） */
export interface InteractiveRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
