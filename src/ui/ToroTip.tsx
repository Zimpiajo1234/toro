import type { ReactNode } from 'react';
import type { LevelTip } from '../core/types';
import { useStore, type Store } from '../core/store';
import { CloseIcon, ToroFace } from './icons';
import { Keycap } from './Keycap';
import { Presence, useFrozen } from './Presence';
import type { GameActions, UIState } from './uiState';

/** What Toro says in each tip. Keyboard and mouse only, like the control hint (it never advertises the gamepad). */
const TIPS: Readonly<Record<LevelTip, { title: string; text: ReactNode }>> = {
  camera: {
    title: '¡Gira la cámara!',
    text: (
      <>
        <Keycap>Q</Keycap> y <Keycap>E</Keycap> para ver el otro lado
      </>
    ),
  },
  forks: {
    title: '¡Sube la horquilla!',
    text: (
      <>
        Cuando estés en la marca, dale a <Keycap>F</Keycap> para subir y a <Keycap>V</Keycap> para bajar
      </>
    ),
  },
};

/**
 * Toro's tip: a small card in the top-left corner with its face, the first time a level needs a control (game/tips.ts
 * decides when; `UIState.tip`). It never stops the game nor takes the focus (Space keeps picking and dropping) and goes
 * on its own after a few seconds, once the player does what it says, or with its ×. It reserves no camera band: the view must not move for it.
 */
export function ToroTip({ store, actions, show }: { store: Store<UIState>; actions: GameActions; show: boolean }) {
  const tip = useStore(store, (s) => s.tip);
  const open = show && tip !== null;
  // On its way out it keeps saying what it said.
  const shown = useFrozen(tip, !open);
  return (
    <Presence show={open} className="tip-layer">
      {shown !== null && (
        <div className="ui-panel tip ui-enter" role="status">
          <span className="tip__face">
            <ToroFace className="tip__toro" />
          </span>
          <div className="tip__body">
            <p className="tip__title">{TIPS[shown].title}</p>
            <p className="tip__text">{TIPS[shown].text}</p>
          </div>
          <button type="button" className="tip__close" aria-label="Cerrar aviso" onClick={() => actions.dismissTip()}>
            <CloseIcon className="tip__close-icon" />
          </button>
        </div>
      )}
    </Presence>
  );
}
