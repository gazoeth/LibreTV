'use client';

import { useState } from 'react';
import type { SearchResultItem } from '@/lib/types';
import { useAppStore } from '@/lib/store';
import { SmartImage } from './smart-image';
import { useDetailPrefetch } from './use-detail-prefetch';

/**
 * 分类片库专属电影级海报卡片（替代原本偏厚重的搜索页横向 VideoCard）：
 * - 2:3 饱满海报 + 左上角克制年份标 + 底部渐变集数/画质标
 * - 悬停浮现磨砂圆形播放键与右上角「选集」按钮
 * - 海报下方仅保留简洁的片名 + 类型/来源两行
 */
export function FilmPosterCard({
  item,
  onPlay,
  onDetail,
}: {
  item: SearchResultItem;
  onPlay: () => void;
  onDetail: () => void;
}) {
  const warmup = useDetailPrefetch(item);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);

  const showImg = !!item.pic && !imgFailed;
  const year = item.year?.trim();
  const validYear = year && /^\d{4}$/.test(year) ? year : '';
  const meta = [item.typeName, item.sourceName].filter(Boolean).join(' · ');

  return (
    <article className="fd-poster-card">
      <div
        className="fd-poster-card-cover"
        role="button"
        tabIndex={0}
        aria-label={`播放 ${item.name}`}
        onClick={onPlay}
        {...warmup}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onPlay();
          }
        }}
      >
        {showImg ? (
          <SmartImage
            url={item.pic}
            mode={imageProxyMode}
            customProxy={customImageProxy}
            alt={item.name}
            className="fd-poster-card-img"
            onExhausted={() => setImgFailed(true)}
          />
        ) : (
          <div className="fd-poster-card-fallback" aria-hidden="true">
            <span>F<b>DY</b></span>
          </div>
        )}

        <div className="fd-poster-card-scrim" aria-hidden="true" />

        {validYear && <span className="fd-poster-card-year">{validYear}</span>}

        <button
          type="button"
          className="fd-poster-card-more"
          aria-label={`${item.name} 选集与详情`}
          title="选集与详情"
          onClick={(e) => {
            e.stopPropagation();
            onDetail();
          }}
        >
          ⋯
        </button>

        <span className="fd-poster-card-play" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.1-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
          </svg>
        </span>

        {item.remarks && (
          <span className="fd-poster-card-badge" title={item.remarks}>
            {item.remarks}
          </span>
        )}
      </div>

      <button type="button" className="fd-poster-card-body" onClick={onPlay} {...warmup}>
        <h3 title={item.name}>{item.name}</h3>
        <p title={meta}>{meta || '点击播放'}</p>
      </button>
    </article>
  );
}
