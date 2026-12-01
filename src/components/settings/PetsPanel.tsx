import { PetGallery } from "../PetGallery";

/**
 * 「角色库」分区
 *
 * 只负责把当前角色与切换动作转交给 `PetGallery`；角色元数据全部来自目录单一数据源，
 * 因此这里不关心具体有哪些角色。
 */
export interface PetsPanelProps {
  currentPetId: string;
  flipHorizontal: boolean;
  onSelectPet: (petId: string) => void;
}

export function PetsPanel({ currentPetId, flipHorizontal, onSelectPet }: PetsPanelProps) {
  return (
    <PetGallery
      currentPetId={currentPetId}
      flipHorizontal={flipHorizontal}
      onSelectPet={onSelectPet}
    />
  );
}