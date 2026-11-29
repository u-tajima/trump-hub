import React from 'react';
import type { Card } from '../types/card';
import { PlayingCard } from './PlayingCard';
import './CardFanHand.css';

/**
 * カードIDなどから決定的に微小な傾き角度 (-maxDeg .. +maxDeg) を算出する。
 */
export function getCardTilt(seed: string, maxDeg = 5): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const normalized = ((hash >>> 0) % 1001) / 500 - 1; // -1 .. +1
  return Number((normalized * maxDeg).toFixed(2));
}

interface TableCardPileProps {
  card?: Card;
  faceDown?: boolean;
  size?: 'sm' | 'md' | 'lg';
  underlayCount?: number;
  underlayBack?: boolean;
  highlight?: boolean;
  badge?: string;
  playKey?: string | number;
  onClick?: () => void;
  disabled?: boolean;
}

const UNDERLAY_PRESETS: { deg: number; x: number; y: number; opacity: number }[] = [
  { deg: -7.5, x: -4, y: 3, opacity: 0.72 },
  { deg: 5.5, x: 4, y: 2, opacity: 0.84 },
  { deg: -2.5, x: -1, y: 1, opacity: 0.92 },
];

export const TableCardPile: React.FC<TableCardPileProps> = ({
  card,
  faceDown = false,
  size = 'lg',
  underlayCount = 2,
  underlayBack = false,
  highlight = false,
  badge,
  playKey,
  onClick,
  disabled = false,
}) => {
  const layers = UNDERLAY_PRESETS.slice(0, Math.max(0, Math.min(3, underlayCount)));
  const seed = card ? card.id : String(playKey ?? 'pile');
  const tilt = getCardTilt(seed, 4.8);
  const topKey = playKey !== undefined ? String(playKey) : card?.id ?? 'back';

  return (
    <div className="table-pile-stage">
      {layers.map((layer, idx) => (
        <div
          key={idx}
          aria-hidden="true"
          className={[
            'table-pile-underlay',
            `table-pile-underlay--${size}`,
            underlayBack ? 'table-pile-underlay--back' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{
            transform: `translate(${layer.x}px, ${layer.y}px) rotate(${layer.deg}deg)`,
            opacity: layer.opacity,
            zIndex: idx + 1,
          }}
        />
      ))}
      <div className="table-pile-top">
        <PlayingCard
          key={topKey}
          card={card}
          faceDown={faceDown}
          size={size}
          playIn
          highlight={highlight}
          badge={badge}
          disabled={disabled}
          onClick={onClick}
          style={{ '--card-tilt': `${tilt}deg` } as React.CSSProperties}
        />
      </div>
    </div>
  );
};

interface TablePlayedFanProps {
  cards: Card[];
  size?: 'sm' | 'md' | 'lg';
  underlayCount?: number;
}

export const TablePlayedFan: React.FC<TablePlayedFanProps> = ({
  cards,
  size = 'md',
  underlayCount = 2,
}) => {
  const count = cards.length;
  const layers = UNDERLAY_PRESETS.slice(0, Math.max(0, Math.min(3, underlayCount)));
  const groupKey = cards.map((c) => c.id).join('_');

  return (
    <div className="table-played-fan-stage">
      {layers.length > 0 && (
        <div className="table-played-underlays" aria-hidden="true">
          {layers.map((layer, idx) => (
            <div
              key={idx}
              className={`table-pile-underlay table-pile-underlay--${size}`}
              style={{
                transform: `translate(${layer.x * 1.4}px, ${layer.y + 3}px) rotate(${layer.deg}deg)`,
                opacity: layer.opacity * 0.65,
                zIndex: idx + 1,
              }}
            />
          ))}
        </div>
      )}
      <div key={groupKey} className="table-played-fan-row">
        {cards.map((card, idx) => {
          const t = count > 1 ? (idx / (count - 1)) * 2 - 1 : 0;
          const baseTilt = count === 1 ? getCardTilt(card.id, 4.8) : Number((t * Math.min(9, count * 2.5)).toFixed(2));
          const archY = count > 1 ? Number((t * t * 6).toFixed(1)) : 0;
          const overlap = count <= 2 ? -10 : count === 3 ? -14 : -18;

          return (
            <div
              key={card.id}
              className="table-played-fan-item"
              style={
                {
                  '--played-overlap': `${overlap}px`,
                  '--played-y': `${archY}px`,
                  '--card-tilt': `${baseTilt}deg`,
                  zIndex: idx + 4,
                } as React.CSSProperties
              }
            >
              <PlayingCard
                card={card}
                size={size}
                playIn
                style={
                  {
                    '--card-tilt': `${baseTilt}deg`,
                    animationDelay: `${idx * 45}ms`,
                  } as React.CSSProperties
                }
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface DeckPileProps {
  count: number;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  disabled?: boolean;
  onClick?: () => void;
  showCountBadge?: boolean;
}

export const DeckPile: React.FC<DeckPileProps> = ({
  count,
  size = 'lg',
  disabled = false,
  onClick,
  showCountBadge = false,
}) => {
  if (count <= 0) {
    return (
      <div className="deck-pile-wrap">
        <div className={`deck-pile-empty deck-pile-empty--${size}`}>0枚</div>
      </div>
    );
  }

  const thicknessClass =
    count >= 16
      ? 'deck-pile-card--thick'
      : count >= 6
      ? 'deck-pile-card--medium'
      : 'deck-pile-card--thin';

  return (
    <div className="deck-pile-wrap">
      <PlayingCard
        faceDown
        size={size}
        disabled={disabled}
        onClick={onClick}
        className={thicknessClass}
      />
      {showCountBadge && <span className="deck-pile-count-pill">{count}</span>}
    </div>
  );
};

interface BlackjackHandStackProps {
  cards: Card[];
  holeHidden?: boolean;
  size?: 'xs' | 'sm' | 'md';
  centered?: boolean;
}

export const BlackjackHandStack: React.FC<BlackjackHandStackProps> = ({
  cards,
  holeHidden = false,
  size = 'sm',
  centered = false,
}) => {
  const total = cards.length + (holeHidden ? 1 : 0);
  const overlap = size === 'xs' ? -10 : size === 'sm' ? -14 : -16;

  return (
    <div className={`bj-hand-stack ${centered ? 'bj-hand-stack--center' : ''}`}>
      {cards.map((card, idx) => {
        const t = total > 1 ? (idx / (total - 1)) * 2 - 1 : 0;
        const tilt = Number((t * Math.min(4, total * 0.9) + getCardTilt(card.id, 1.4)).toFixed(2));
        const y = Number((t * t * 3).toFixed(1));
        return (
          <div
            key={card.id}
            className="bj-hand-stack-item"
            style={
              {
                '--bj-overlap': `${overlap}px`,
                '--bj-y': `${y}px`,
                '--card-tilt': `${tilt}deg`,
                zIndex: idx + 1,
              } as React.CSSProperties
            }
          >
            <PlayingCard
              card={card}
              size={size}
              playIn
              style={{ '--card-tilt': `${tilt}deg` } as React.CSSProperties}
            />
          </div>
        );
      })}
      {holeHidden && (
        <div
          key="hole-card"
          className="bj-hand-stack-item"
          style={
            {
              '--bj-overlap': `${overlap}px`,
              '--bj-y': '2px',
              '--card-tilt': '2.4deg',
              zIndex: total + 1,
            } as React.CSSProperties
          }
        >
          <PlayingCard
            faceDown
            size={size}
            playIn
            style={{ '--card-tilt': '2.4deg' } as React.CSSProperties}
          />
        </div>
      )}
    </div>
  );
};
