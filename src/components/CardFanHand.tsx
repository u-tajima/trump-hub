import React, { useEffect, useRef, useState } from 'react';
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

function getCardBaseWidth(size: 'xs' | 'sm' | 'md' | 'lg', isTablet: boolean): number {
  if (isTablet) {
    if (size === 'xs') return 42;
    if (size === 'sm') return 58;
    if (size === 'lg') return 78;
    return 68;
  }
  if (size === 'xs') return 42;
  if (size === 'sm') return 50;
  if (size === 'lg') return 68;
  return 58;
}

function getRowFanLayout(
  rowCount: number,
  availWidth: number,
  cardWidth: number
): {
  maxAngle: number;
  maxArchY: number;
  overlapPx: number;
} {
  if (rowCount <= 1) {
    return { maxAngle: 0, maxArchY: 0, overlapPx: 0 };
  }

  // 少ない枚数でも自然に軽く重なり、多い枚数はコンテナ幅へ厳密にフィットさせる
  const idealStep = rowCount <= 4 ? cardWidth * 0.86 : cardWidth * 0.72;
  const fitStep = (availWidth - cardWidth) / (rowCount - 1);
  const step = Math.max(14, Math.min(idealStep, fitStep));
  const overlapPx = Number((step - cardWidth).toFixed(2));

  const maxAngle =
    rowCount === 2 ? 3 : Math.min(11.5, 4 + rowCount * 0.65);
  const maxArchY =
    rowCount === 2 ? 2 : Math.min(13, 3.5 + rowCount * 0.85);

  return { maxAngle, maxArchY, overlapPx };
}

export const CardFanHand: React.FC<CardFanHandProps> = ({
  items,
  size = 'md',
  className = '',
  compact = false,
  ariaLabel = '手札',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(340);
  const [isTablet, setIsTablet] = useState<boolean>(
    typeof window !== 'undefined' ? window.innerWidth >= 720 : false
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
      setIsTablet(window.innerWidth >= 720);
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const count = items.length;
  const cardWidth = getCardBaseWidth(size, isTablet);
  // 傾いた両端カードが画面端で切れないように左右の安全余白を確保
  const sideSafety = isTablet ? 28 : 22;
  const availWidth = Math.max(cardWidth + 40, containerWidth - sideSafety);

  // 左上の数字＋スートがはっきり読める最小ステップ幅
  const minReadableStep = isTablet ? 23 : 19;
  const maxPerRow = Math.max(6, Math.floor((availWidth - cardWidth) / minReadableStep) + 1);

  // 1段に収まる枚数なら1段の扇、収まらない大量手札（2人戦の26枚等）は2段の扇へ自動分割し横スクロールゼロを維持
  const rows: CardFanItem[][] =
    count <= maxPerRow
      ? [items]
      : [items.slice(0, Math.ceil(count / 2)), items.slice(Math.ceil(count / 2))];

  const isMultiRow = rows.length > 1;

  return (
    <div
      ref={containerRef}
      className={[
        'card-fan-wrap',
        compact ? 'card-fan-wrap--compact' : '',
        isMultiRow ? 'card-fan-wrap--multi' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      role="group"
      aria-label={ariaLabel}
    >
      {rows.map((rowItems, rowIdx) => {
        const rowCount = rowItems.length;
        const { maxAngle, maxArchY, overlapPx } = getRowFanLayout(
          rowCount,
          availWidth,
          cardWidth
        );

        return (
          <div
            key={rowIdx}
            className={`card-fan-track ${isMultiRow && rowIdx === 0 ? 'card-fan-track--back' : ''}`}
          >
            {rowItems.map((item, idx) => {
              const t = rowCount > 1 ? (idx / (rowCount - 1)) * 2 - 1 : 0;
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
                '--fan-z': rowIdx * 30 + idx + 1,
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
        );
      })}
    </div>
  );
};
