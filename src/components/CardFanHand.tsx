import React from 'react';
import type { Card } from '../types/card';
import { PlayingCard } from './PlayingCard';
import './CardFanHand.css';

export interface CardFanItem {
  id: string;
  card?: Card;
  faceDown?: boolean;
  selected?: boolean;
  disabled?: boolean;
  highlight?: boolean;
  animateIn?: boolean;
  flipIn?: boolean;
  badge?: string;
  onClick?: () => void;
}

interface CardFanHandProps {
  items: CardFanItem[];
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
  compact?: boolean;
  ariaLabel?: string;
}

function getFanParams(count: number): {
  maxAngle: number;
  maxArchY: number;
  overlapPx: number;
} {
  if (count <= 1) {
    return { maxAngle: 0, maxArchY: 0, overlapPx: 0 };
  }
  if (count === 2) {
    return { maxAngle: 3, maxArchY: 2, overlapPx: -4 };
  }
  if (count <= 5) {
    return {
      maxAngle: Math.min(10, 4.5 + count * 1.1),
      maxArchY: Math.min(12, 4 + count * 1.5),
      overlapPx: -8,
    };
  }
  if (count <= 10) {
    return {
      maxAngle: Math.min(13, 9 + (count - 5) * 0.8),
      maxArchY: Math.min(15, 11 + (count - 5) * 0.8),
      overlapPx: -18,
    };
  }
  return {
    maxAngle: 14,
    maxArchY: 17,
    overlapPx: -24,
  };
}

export const CardFanHand: React.FC<CardFanHandProps> = ({
  items,
  size = 'md',
  className = '',
  compact = false,
  ariaLabel = '手札',
}) => {
  const count = items.length;
  const { maxAngle, maxArchY, overlapPx } = getFanParams(count);

  return (
    <div
      className={['card-fan-scroll', compact ? 'card-fan-scroll--compact' : '', className]
        .filter(Boolean)
        .join(' ')}
      role="group"
      aria-label={ariaLabel}
    >
      <div className="card-fan-track">
        {items.map((item, idx) => {
          const t = count > 1 ? (idx / (count - 1)) * 2 - 1 : 0;
          const deg = Number((t * maxAngle).toFixed(2));
          const archY = Number((t * t * maxArchY).toFixed(1));
          const interactive = Boolean(item.onClick) && !item.disabled;

          const slotClasses = [
            'card-fan-slot',
            item.selected ? 'is-selected' : '',
            item.disabled ? 'is-disabled' : '',
            item.highlight ? 'is-highlight' : '',
            interactive ? 'is-interactive' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const slotStyle = {
            '--fan-deg': `${deg}deg`,
            '--fan-y': `${archY}px`,
            '--fan-z': idx + 1,
            '--fan-overlap': `${overlapPx}px`,
          } as React.CSSProperties;

          return (
            <div key={item.id} className={slotClasses} style={slotStyle}>
              <PlayingCard
                card={item.card}
                faceDown={item.faceDown}
                size={size}
                selected={item.selected}
                disabled={item.disabled}
                highlight={item.highlight}
                animateIn={item.animateIn}
                flipIn={item.flipIn}
                badge={item.badge}
                onClick={item.onClick}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};
