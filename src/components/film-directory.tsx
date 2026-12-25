'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Header } from './header';
import { DetailModal } from './detail-modal';
import { FilmPosterCard } from './film-poster-card';
import { useAuth } from './auth';
import { FILM_TYPES, isFilmType, type FilmCatalog } from '@/lib/film-types';
import type { SearchResultItem } from '@/lib/types';
import { buildWatchUrl } from '@/lib/utils';
import { ZIP0_LINE_KEYS } from '@/lib/builtin-vod-sources';
import { subscribeMediaQueryChange } from '@/lib/media-query';

const FILM_TYPE_ICONS: Record<string, string> = {
  movie: '🎬',
  tv: '📺',
  short: '⚡',
  variety: '✨',
  documentary: '🌍',
  anime: '🌀',
  sports: '🏆',
};

export function FilmDirectory() {
  const params = useSearchParams(); const router = useRouter(); const { verified } = useAuth();
  const rawType = params.get('type') || 'movie'; const type = isFilmType(rawType) ? rawType : 'movie';
  const aggregated = !params.get('source');
  const [aggregateData, setAggregateData] = useState<FilmCatalog>();
  const [aggregateRevision, setAggregateRevision] = useState(0);
  const [aggregatePending, setAggregatePending] = useState(false);
  const [aggregateError, setAggregateError] = useState('');
  const [aggregateHasNext, setAggregateHasNext] = useState(false);
  const page = Math.max(1, Number(params.get('page')) || 1);
  const current = FILM_TYPES.find(t => t.key === type)!;
  const [areaFilter, setAreaFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [sortOrder, setSortOrder] = useState('latest');
  const sourceKey = params.get('source') || '';
  const categoryKey = params.get('category') || '';
  useEffect(() => { setAreaFilter(''); setYearFilter(''); setSortOrder('latest'); }, [type, page, sourceKey, categoryKey]);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 761px)');
    const sync = () => {
      // 默认收起大面积筛选抽屉，把首屏视觉重心留给海报墙
      if (!media.matches) setFiltersOpen(false);
    };
    sync();
    return subscribeMediaQueryChange(media, sync);
  }, []);

  const [health, setHealth] = useState<Record<string, { state: 'checking' | 'ok' | 'empty' | 'error'; count?: number; ms?: number; category?: string }>>({});
  const [checking, setChecking] = useState(false);
  const healthController = useRef<AbortController | null>(null);
  useEffect(() => { healthController.current?.abort(); setHealth({}); setChecking(false); return () => healthController.current?.abort(); }, [type, aggregated, page]);
  const [opened, setOpened] = useState<SearchResultItem | null>(null);
  const query = new URLSearchParams({ type, page: String(page) });
  for (const name of ['source', 'category']) { const value = params.get(name); if (value) query.set(name, value); }
  const queryString = query.toString();
  const catalog = useQuery<FilmCatalog>({
    queryKey: ['film-catalog', queryString], enabled: verified && !aggregated, staleTime: 90_000, retry: false, placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => { const r = await fetch(`/api/catalog?${queryString}`, { signal }); const data = await r.json(); if (!r.ok) throw new Error(data.error || '读取片库失败'); return data; },
  });
  function navigate(values: Record<string, string | undefined>) {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(values)) { if (value) next.set(key, value); else next.delete(key); }
    router.push(`/films?${next.toString()}`, { scroll: false });
  }
  useEffect(() => {
    if (!aggregated || !verified) return;
    const controller = new AbortController();
    setAggregatePending(true); setAggregateData(undefined); setAggregateError(''); setAggregateHasNext(false); setHealth({});
    const seen = new Set<string>();
    let current: FilmCatalog = { source: { key: 'aggregate', name: '聚合来源' }, sources: [], categories: [], category: '', type, page, pageCount: page, total: 0, list: [], ms: 0, warnings: [] };
    const started = performance.now();
    let completed = false;
    async function read() {
      try {
        const response = await fetch(`/api/catalog/aggregate?${new URLSearchParams({ type, page: String(page) })}`, { signal: controller.signal });
        if (!response.ok || !response.body) throw new Error('暂时无法连接聚合目录');
        const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
        while (!controller.signal.aborted) {
          const chunk = await reader.read();
          if (controller.signal.aborted) return;
          buffer += decoder.decode(chunk.value, { stream: !chunk.done });
          const lines = buffer.split('\n'); buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.event === 'start') {
              current = { ...current, sources: event.sources };
              setHealth(Object.fromEntries(current.sources.map(source => [source.key, { state: 'checking' as const }])));
            } else if (event.event === 'source') {
              const items = (event.list as SearchResultItem[]).filter(item => {
                const identity = `${item.name.normalize('NFKC').replace(/\s+/g, '').toLowerCase()}:${item.year || 'unknown'}`;
                if (seen.has(identity)) return false; seen.add(identity); return true;
              });
              current = { ...current, list: [...current.list, ...items], warnings: [...current.warnings, ...(event.warnings || [])], ms: Math.round(performance.now() - started) };
              setHealth(previous => ({ ...previous, [event.key]: { state: event.state, count: event.list.length, ms: event.ms, category: event.category } }));
              if (event.pageCount > page) setAggregateHasNext(true);
            } else if (event.event === 'done') { completed = true; }
            setAggregateData(current);
          }
          if (chunk.done) break;
        }
      } catch (error) {
        if (!controller.signal.aborted) setAggregateError(error instanceof Error ? error.message : '聚合目录读取中断');
      } finally {
        if (!controller.signal.aborted) {
          setAggregatePending(false);
          if (!completed) {
            setAggregateError(previous => previous || '来源连接提前结束，未响应的来源已标记为中断');
            setHealth(previous => Object.fromEntries(Object.entries(previous).map(([key, value]) => [key, value.state === 'checking' ? { state: 'error' as const, category: '读取中断' } : value])));
          }
        }
      }
    }
    void read(); return () => controller.abort();
  }, [aggregated, type, page, verified, aggregateRevision]);
  const data = aggregated ? aggregateData : catalog.data;
  const fetching = aggregated ? aggregatePending : catalog.isFetching;
  const loadedItems = data?.list || [];
  const readYear = (item: SearchResultItem) => /^\d{4}$/.test(item.year?.trim() || '') ? Number(item.year!.trim()) : null;
  const areas = [...new Set(loadedItems.map(item => item.area?.trim()).filter((area): area is string => !!area))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const years = [...new Set(loadedItems.map(readYear).filter((year): year is number => year !== null))].sort((a, b) => b - a);
  const currentYear = new Date().getFullYear();
  const decades = [...new Set(years.map(year => Math.floor(year / 10) * 10))];
  const visibleItems = loadedItems.filter(item => {
    const area = item.area?.trim() || '__unknown'; const year = readYear(item);
    const matchesArea = !areaFilter || area === areaFilter;
    const matchesYear = !yearFilter || (yearFilter === '__unknown' ? year === null : yearFilter.startsWith('decade:') ? year !== null && Math.floor(year / 10) * 10 === Number(yearFilter.slice(7)) : year === Number(yearFilter));
    return matchesArea && matchesYear;
  });
  const readRecency = (item: SearchResultItem) => {
    if (item.updatedAt) {
      const ts = Date.parse(item.updatedAt.replace(' ', 'T'));
      if (Number.isFinite(ts)) return ts;
    }
    const y = readYear(item);
    return y !== null ? Date.UTC(y, 0, 1) : -1;
  };
  if (sortOrder === 'latest') visibleItems.sort((a, b) => readRecency(b) - readRecency(a));
  else if (sortOrder === 'year') visibleItems.sort((a, b) => (readYear(b) ?? -1) - (readYear(a) ?? -1));
  const clearFilters = () => { setAreaFilter(''); setYearFilter(''); setSortOrder('latest'); };
  async function checkSources() {
    if (!data || aggregated || data.type !== type || checking) return;
    healthController.current?.abort();
    const controller = new AbortController(); healthController.current = controller;
    setChecking(true); setHealth({});
    const queue = [...data.sources];
    // 限制并发，检查结果只代表当前分类目录的响应，不代表播放可用性。
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length && !controller.signal.aborted) {
        const source = queue.shift()!;
        setHealth(previous => ({ ...previous, [source.key]: { state: 'checking' } }));
        const started = performance.now();
        const timeout = AbortSignal.timeout(16_000);
        try {
          const response = await fetch(`/api/catalog?${new URLSearchParams({ type, source: source.key, page: '1' })}`, { signal: AbortSignal.any([controller.signal, timeout]) });
          const result: FilmCatalog = await response.json();
          if (!response.ok || result.source?.key !== source.key) throw new Error('来源未响应');
          if (!controller.signal.aborted) setHealth(previous => ({ ...previous, [source.key]: { state: result.list.length ? 'ok' : 'empty', count: result.list.length, ms: Math.round(performance.now() - started) } }));
        } catch {
          if (!controller.signal.aborted) setHealth(previous => ({ ...previous, [source.key]: { state: 'error' } }));
        }
      }
    }));
    if (!controller.signal.aborted) setChecking(false);
  }
  const healthValues = Object.values(health);
  const okSourceCount = healthValues.filter(h => h.state === 'ok').length;
  const activeFilterCount = (areaFilter ? 1 : 0) + (yearFilter ? 1 : 0) + (sortOrder !== 'latest' ? 1 : 0);

  return <div className="zip-home fd-films min-h-screen">
    <Header landing />
    <main className="fd-films-shell">
      <section className="fd-films-library" aria-labelledby="film-title">
        {/* 顶部 Sticky 磨砂分类导航条：左侧 7 大分类胶囊，右侧紧凑片库搜索 */}
        <div className="fd-films-dock">
          <nav className="fd-films-tabs" aria-label="影视分类">
            {FILM_TYPES.map(t => (
              <Link
                key={t.key}
                href={`/films?type=${t.key}`}
                aria-current={type === t.key ? 'page' : undefined}
              >
                <span aria-hidden="true">{FILM_TYPE_ICONS[t.key] || '🎞'}</span>
                {t.name}
              </Link>
            ))}
          </nav>
          <form
            className="fd-films-search-mini"
            onSubmit={e => {
              e.preventDefault();
              if (search.trim()) router.push(`/?s=${encodeURIComponent(search.trim())}`);
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              id="films-search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={`搜索${current.name}或全部片名…`}
              aria-label="搜索所有影视来源"
              type="search"
              maxLength={120}
            />
            {search.trim() && (
              <button type="submit">搜索</button>
            )}
          </form>
        </div>

        {/* 紧凑影院标题带 + 单行磨砂工具栏 */}
        <header className="fd-films-hero">
          <div className="fd-films-hero-title">
            <h1 id="film-title">
              <span className="fd-films-hero-icon" aria-hidden="true">{FILM_TYPE_ICONS[type] || '🎬'}</span>
              {current.name}
            </h1>
            <p>
              {current.caption}
              <span className="fd-films-hero-stat">
                {!verified
                  ? '请先完成访问验证'
                  : fetching
                    ? '正在同步最新更新…'
                    : data
                      ? ` · ${aggregated ? `聚合 ${data.list.length} 部去重片单` : `${data.source.name} · 收录 ${data.total.toLocaleString()} 条`}`
                      : ''}
              </span>
            </p>
          </div>

          <div className="fd-films-toolbar">
            <label className="fd-films-select-pill">
              <span className="sr-only">内容来源</span>
              <select
                value={params.get('source') || ''}
                onChange={e => navigate({ source: e.target.value, category: undefined, page: '1' })}
              >
                <option value="">聚合优选 (12源)</option>
                <optgroup label="常用点播来源">
                  {ZIP0_LINE_KEYS.map((key, i) => {
                    const source = data?.sources.find(s => s.key === key);
                    return source ? <option key={key} value={key}>线路 {i + 1} · {source.name}</option> : null;
                  })}
                </optgroup>
                <optgroup label="其他点播来源">
                  {data?.sources.filter(s => !ZIP0_LINE_KEYS.some(key => key === s.key)).map(s => (
                    <option key={s.key} value={s.key}>{s.name}</option>
                  ))}
                </optgroup>
              </select>
            </label>

            <div className="fd-films-sort-pills" role="group" aria-label="排序方式">
              {(
                [
                  { id: 'latest', label: '最新' },
                  { id: 'year', label: '年份' },
                  { id: 'source', label: '默认' },
                ] as const
              ).map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={sortOrder === opt.id}
                  onClick={() => setSortOrder(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="fd-films-tool-btn"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(v => !v)}
            >
              筛选{activeFilterCount > 0 && <b>{activeFilterCount}</b>}
            </button>

            <button
              type="button"
              className="fd-films-tool-btn"
              aria-expanded={healthOpen}
              onClick={() => setHealthOpen(v => !v)}
              title="查看来源响应状态"
            >
              <i className={`fd-health-dot ${fetching ? 'is-pulse' : okSourceCount > 0 ? 'is-ok' : ''}`} />
              {healthValues.length ? `${okSourceCount}源在线` : '源状态'}
            </button>

            {!aggregated && (
              <button
                type="button"
                className="fd-films-tool-btn"
                onClick={() => catalog.refetch()}
                disabled={fetching}
                aria-label="刷新片库"
              >
                ↻
              </button>
            )}
          </div>
        </header>

        {/* 单源模式下的横向细分类型胶囊 */}
        {data && data.categories.length > 1 && (
          <nav className="fd-films-subcategories" aria-label="细分类型">
            {data.categories.map(category => (
              <button
                key={category.id}
                aria-pressed={String(data.category) === String(category.id)}
                disabled={fetching}
                onClick={() => navigate({ category: String(category.id), source: data.source.key, page: '1' })}
              >
                {category.name}
              </button>
            ))}
          </nav>
        )}

        {/* 按需展开的磨砂玻璃筛选抽屉 */}
        {filtersOpen && (
          <section className="fd-films-drawer" aria-label="筛选本页影片">
            <div className="fd-films-drawer-row">
              <strong>地区</strong>
              <div>
                <button aria-pressed={!areaFilter} onClick={() => setAreaFilter('')}>全部</button>
                {areas.map(area => (
                  <button key={area} aria-pressed={areaFilter === area} onClick={() => setAreaFilter(area)}>{area}</button>
                ))}
                <button aria-pressed={areaFilter === '__unknown'} onClick={() => setAreaFilter('__unknown')}>未知</button>
              </div>
            </div>
            <div className="fd-films-drawer-row">
              <strong>年份</strong>
              <div>
                <button aria-pressed={!yearFilter} onClick={() => setYearFilter('')}>全部</button>
                {years.filter(year => year >= currentYear - 1).map(year => (
                  <button key={year} aria-pressed={yearFilter === String(year)} onClick={() => setYearFilter(String(year))}>
                    {year === currentYear ? `今年 ${year}` : year === currentYear - 1 ? `去年 ${year}` : year}
                  </button>
                ))}
                {decades.map(decade => (
                  <button key={decade} aria-pressed={yearFilter === `decade:${decade}`} onClick={() => setYearFilter(`decade:${decade}`)}>
                    {decade}s
                  </button>
                ))}
                <button aria-pressed={yearFilter === '__unknown'} onClick={() => setYearFilter('__unknown')}>未知</button>
              </div>
            </div>
            <div className="fd-films-drawer-foot">
              <span>仅筛选本页已加载结果 · {visibleItems.length} / {loadedItems.length} 部符合</span>
              {activeFilterCount > 0 && (
                <button type="button" onClick={clearFilters}>重置筛选 ↻</button>
              )}
            </div>
          </section>
        )}

        {/* 按需展开的来源健康状态面板 */}
        {healthOpen && (
          <section className="fd-films-health-drawer" aria-label="来源健康状态">
            <div className="fd-films-health-intro">
              <p>
                {aggregated
                  ? '聚合优选 12 个常规来源，稀疏父分类自动合并主要子分类并按最新更新时间排序；点击任意来源可单独浏览。'
                  : '检测当前分类目录响应；播放可用性请在播放页检测。'}
              </p>
              <button
                type="button"
                onClick={checkSources}
                disabled={!data || aggregated || data.type !== type || checking}
              >
                {aggregated ? (aggregatePending ? '目录检测中…' : '已自动检测') : checking ? '检测中…' : healthValues.length ? '重新检测' : '检测全部'}
              </button>
            </div>
            <div className="fd-films-health-grid">
              {data?.sources.map(source => {
                const result = health[source.key];
                return (
                  <button
                    key={source.key}
                    className={result ? `is-${result.state}` : ''}
                    onClick={() => {
                      setHealthOpen(false);
                      navigate({ source: source.key, category: undefined, page: '1' });
                    }}
                    aria-pressed={data.source.key === source.key}
                  >
                    <i aria-hidden="true">{result?.state === 'ok' ? '✓' : result?.state === 'error' ? '×' : '○'}</i>
                    <span>
                      <strong>{source.name}</strong>
                      <small>
                        {result?.category && <>{result.category} · </>}
                        {result?.state === 'checking' ? '检测中' : result?.state === 'error' ? '暂时不可用' : result ? `${result.count} 条` : '未检测'}
                      </small>
                    </span>
                    {result?.ms !== undefined && <em>{(result.ms / 1000).toFixed(1)}s</em>}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 已激活的筛选标签 */}
        {activeFilterCount > 0 && (
          <div className="fd-films-active-chips" aria-label="当前生效的筛选条件">
            {areaFilter && <button type="button" onClick={() => setAreaFilter('')}>地区：{areaFilter === '__unknown' ? '未知' : areaFilter} ×</button>}
            {yearFilter && <button type="button" onClick={() => setYearFilter('')}>年份：{yearFilter === '__unknown' ? '未知' : yearFilter.startsWith('decade:') ? `${yearFilter.slice(7)}s` : yearFilter} ×</button>}
            {sortOrder !== 'latest' && <button type="button" onClick={() => setSortOrder('latest')}>排序：{sortOrder === 'year' ? '年份较新' : '来源顺序'} ×</button>}
            <button type="button" className="fd-films-chip-reset" onClick={clearFilters}>重置全部</button>
          </div>
        )}

        {/* 海报墙主体 */}
        {(aggregated ? !!aggregateError && !data?.list.length : catalog.isError) ? (
          <div className="fd-films-empty">
            <h2>这条来源暂时没有准备好</h2>
            <p>{aggregated ? aggregateError : catalog.error?.message}</p>
            <button onClick={() => aggregated ? setAggregateRevision(value => value + 1) : catalog.refetch()}>重新读取</button>
            <button onClick={() => navigate({ source: aggregated ? data?.sources[0]?.key : undefined, category: undefined, page: '1' })}>
              {aggregated ? '浏览单一来源' : '切换聚合来源'}
            </button>
          </div>
        ) : !data ? (
          <div className="fd-films-grid" aria-label="正在加载影片">
            {Array.from({ length: 12 }, (_, i) => (
              <div className="fd-films-skeleton-card" key={i}>
                <div className="fd-films-skeleton" />
                <span />
                <em />
              </div>
            ))}
          </div>
        ) : (
          <>
            {aggregated && aggregateError && (
              <p className="fd-films-warning" role="status">
                部分结果已保留，连接中断：{aggregateError}{' '}
                <button onClick={() => setAggregateRevision(value => value + 1)}>重新连接</button>
              </p>
            )}
            {visibleItems.length ? (
              <div className="fd-films-grid" aria-busy={!aggregated && fetching}>
                {visibleItems.map(item => (
                  <FilmPosterCard
                    key={`${item.sourceKey}:${item.vodId}`}
                    item={item}
                    onPlay={() =>
                      router.push(
                        buildWatchUrl({
                          sourceKey: item.sourceKey,
                          vodId: item.vodId,
                          index: 0,
                          title: item.name,
                          sourceUrl: item.sourceUrl,
                        })
                      )
                    }
                    onDetail={() => setOpened(item)}
                  />
                ))}
              </div>
            ) : (
              <div className="fd-films-empty">
                {areaFilter || yearFilter ? (
                  <>
                    <h2>本页暂时没有符合条件的影片</h2>
                    <p>筛选仅针对已加载内容，可清除条件或翻页继续浏览。</p>
                    <button onClick={clearFilters}>清除筛选</button>
                  </>
                ) : (
                  <>
                    <h2>{aggregated && aggregatePending ? '正在同步最新影片…' : '这个分类暂时没有内容'}</h2>
                    <p>{aggregated && aggregatePending ? '可用来源的内容会陆续呈现，无需等待全部完成。' : '可以切换细分类型或内容来源继续浏览。'}</p>
                  </>
                )}
              </div>
            )}
            <nav className="fd-films-pagination" aria-label="片库分页">
              <button disabled={page <= 1 || fetching} onClick={() => navigate({ page: String(page - 1) })}>
                ← 上一页
              </button>
              <span>
                {data.page} <small>{aggregated ? '聚合页码' : `/ ${data.pageCount}`}</small>
              </span>
              <button disabled={(aggregated ? !aggregateHasNext : page >= data.pageCount) || fetching} onClick={() => navigate({ page: String(page + 1) })}>
                下一页 →
              </button>
            </nav>
          </>
        )}
      </section>

      <footer className="fd-films-footer">
        <Link href="/">Free<span>DY</span></Link>
        <p>片库内容来自公开点播接口，最新更新时间自动置顶。点击海报即刻播放，右上角「⋯」可查看详情与选集。</p>
        <Link href="/tv">探索全球电视 ↗</Link>
      </footer>
    </main>
    <DetailModal item={opened} onClose={() => setOpened(null)} />
  </div>;
}
