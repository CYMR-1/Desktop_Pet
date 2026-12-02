import { PetGallery } from "../../PetGallery";
import { useSettingsActions, useSettingsState } from "../store/SettingsContext";

/** 「角色库」工作区面板 */
export function PetsPanel() {
  const { settings } = useSettingsState();
  const { setCurrentPet } = useSettingsActions();

  return (
    <PetGallery
      currentPetId={settings.petId}
      flipHorizontal={settings.flipHorizontal}
      onSelectPet={(petId) => {
        if (petId === settings.petId) {
          return;
        }
        void setCurrentPet(petId);
      }}
    />
  );
}
