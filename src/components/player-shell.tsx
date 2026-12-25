'use client';

import { useEffect, useRef, useState } from 'react';
import Artplayer from 'artplayer';
import Hls, { type HlsConfig } from 'hls.js';

import { PlaybackRecovery, describeHlsError } from '@/lib/playback-recovery';
import { createHlsLoader } from '@/lib/hls-loader';
import {
  getVideoPrefetcher,
  getNextEpisodePrefetcher,
} from '@/lib/video-prefetcher';
import { loadCacheSettings } from '@/lib/video-cache';
import { formatTime } from '@/lib/utils';
import { getHlsPlaybackEngine, prefersNativeHls } from '@/lib/player-compat';
import { proxyBaseForAdFilter, type AdFilterLevel, type AdFilterResult } from '@/lib/m3u8';

/**
 * 播放器外壳：ArtPlayer + hls.js（旧版 player.js 的 React 化）。
 * 保留：广告分片过滤、自动连播回调、进度回调、快捷键、移动端长按倍速、错误恢复。
 * 移除：DOM 手工操作、watch.html 跳转链、localStorage 状态总线。
 *
 * 关键设计：ArtPlayer 实例只在挂载时创建一次，换集（url 变化）只「切换 HLS 源」
 * 而不销毁重建。否则在「网页全屏（页面全屏）」下整实例重建会丢失全屏上下文、
 * 重建 <video> 元素，触发「黑屏有声」的渲染竞态。
 */

interface PlayerShellProps {
  url: string;
  title: string;
  adFilter: boolean;
  /** KVideo 多维评分广告过滤强度 */
  adFilterLevel?: AdFilterLevel;
  autoplayNext: boolean;
  /** 剧集标识 `${source}:${vodId}:${episodeIndex}`（片段缓存按集淘汰的分组键） */
  episodeKey?: string;
  /** 下一集 m3u8 地址：当前集预取完成后预热下一集前 7 分钟 */
  nextUrl?: string;
  nextEpisodeKey?: string;
  /** 进度恢复：优先 URL position，其次查询该回调（返回 0 表示无记录） */
  getRestorePosition?: () => number | Promise<number>;
  onTimeUpdate?: (position: number, duration: number) => void;
  onEnded?: () => void;
  onPause?: (position: number, duration: number) => void;
  /** 广告过滤结果回调：供播放页展示本次拦截段数与时长 */
  onAdFiltered?: (stats: AdFilterResult) => void;
  /** 恢复策略判源不可用（重试耗尽/格式硬失败）时回调：父级弹出换源面板 */
  onRequestSwitchSource?: (reason: string) => void;
  /** 提供给电视遥控按钮的稳定播放控制接口。 */
  onRegisterRemoteControls?: (controls: PlayerRemoteControls | null) => void;
}

export interface PlayerRemoteControls {
  togglePlayback: () => void;
  seekBy: (seconds: number) => void;
  toggleFullscreen: () => void;
}

export function PlayerShell({
  url,
  title,
  adFilter,
  adFilterLevel = 'balanced',
  autoplayNext,
  episodeKey,
  nextUrl,
  nextEpisodeKey,
  getRestorePosition,
  onTimeUpdate,
  onEnded,
  onPause,
  onAdFiltered,
  onRequestSwitchSource,
  onRegisterRemoteControls,
}: PlayerShellProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const artRef = useRef<any>(null);
  const hlsRef = useRef<Hls | null>(null);
  const nativeHlsRef = useRef(false);
  const nativeCleanupRef = useRef<(() => void) | null>(null);
  const startupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  // 起播前的品牌占位图，实际开始播放后隐藏
  const [showPoster, setShowPoster] = useState(true);
  // 吸收自 KVideo：精细卡顿检测指示、分辨率自动徽章、切片广告拦截反馈徽章
  const [isStalled, setIsStalled] = useState(false);
  const [resolutionLabel, setResolutionLabel] = useState('');
  const [resolutionVisible, setResolutionVisible] = useState(false);
  const [adBadge, setAdBadge] = useState('');
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const adBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const adTotalRef = useRef({ segments: 0, seconds: 0 });
  const resolutionLabelRef = useRef('');

  // 始终持有最新 props/回调，避免重建播放器
  const propsRef = useRef({
    url, title, adFilter, adFilterLevel, autoplayNext, episodeKey, nextUrl, nextEpisodeKey,
    getRestorePosition, onTimeUpdate, onEnded, onPause, onAdFiltered, onRequestSwitchSource, onRegisterRemoteControls,
  });
  propsRef.current = {
    url, title, adFilter, adFilterLevel, autoplayNext, episodeKey, nextUrl, nextEpisodeKey,
    getRestorePosition, onTimeUpdate, onEnded, onPause, onAdFiltered, onRequestSwitchSource, onRegisterRemoteControls,
  };

  // 跨集共享、每次换集重置的播放链路状态
  // 媒体健康度：音频轨可播不代表视频轨正常（「黑屏但有声」的假死态）。
  // 仅当有分片真正进入 MSE buffer 后才视为恢复，错误遮罩才能被清除。
  const mediaHealthyRef = useRef(true);
  const playbackStartedRef = useRef(false);
  // 起播阶段的 video 元素级错误允许自愈重试一次（重建 hls/MSE）
  const videoErrorRetryUsedRef = useRef(false);
  // 进度恢复每集只执行一次（MANIFEST_PARSED 可能因代理回退再次触发）
  const restoredRef = useRef(false);
  // timeupdate 续跑预取的游标：必须按集清零，否则会沿用上一集的时间戳推迟首次续跑
  const lastPrefetchEnsureRef = useRef(0);
  // setupHls 可能改走代理形式，video:error 重试要用最近一次的地址
  const currentMediaUrlRef = useRef(url);
  // 本集的恢复策略实例：跨直连/代理两级重建共享计数
  const recoveryRef = useRef<PlaybackRecovery | null>(null);
  // 自然播完标记，卸载时不回写进度（避免覆盖「已看完」记录）
  const endedRef = useRef(false);

  const showHint = (text: string) => {
    setHint(text);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => setHint(''), 2500);
  };

  const flashResolutionBadge = (label?: string) => {
    const next = label ?? resolutionLabelRef.current;
    if (!next) return;
    resolutionLabelRef.current = next;
    setResolutionLabel(next);
    setResolutionVisible(true);
    if (resTimerRef.current) clearTimeout(resTimerRef.current);
    resTimerRef.current = setTimeout(() => setResolutionVisible(false), 4500);
  };

  const formatResolution = (width: number, height: number): string => {
    const maxDim = Math.max(width, height);
    if (maxDim >= 3800 || height >= 2100) return '4K UHD';
    if (maxDim >= 2500 || height >= 1400) return '2K QHD';
    if (maxDim >= 1800 || height >= 1000) return '1080P FHD';
    if (maxDim >= 1200 || height >= 700) return '720P HD';
    if (height >= 480) return '480P SD';
    return width && height ? `${width}×${height}` : '';
  };

  const handleAdFiltered = (stats: AdFilterResult) => {
    adTotalRef.current = {
      segments: adTotalRef.current.segments + stats.removedSegments,
      seconds: Math.round((adTotalRef.current.seconds + stats.removedSeconds) * 10) / 10,
    };
    const totalSec = Math.round(adTotalRef.current.seconds);
    const label = totalSec > 0
      ? `已跳过 ${adTotalRef.current.segments} 片插播 · 约 ${totalSec}s`
      : `已跳过 ${adTotalRef.current.segments} 片插播`;
    setAdBadge(label);
    if (adBadgeTimerRef.current) clearTimeout(adBadgeTimerRef.current);
    adBadgeTimerRef.current = setTimeout(() => setAdBadge(''), 6500);
    propsRef.current.onAdFiltered?.({
      ...stats,
      removedSegments: adTotalRef.current.segments,
      removedSeconds: adTotalRef.current.seconds,
    });
  };

  const requestPlayback = (video: HTMLVideoElement, fromClick = false) => {
    // 同步调用保留点击事件的用户手势，不能先等待异步请求。
    const result = video.play();
    if (result && typeof result.catch === 'function') result.catch((reason: unknown) => {
      const name = reason && typeof reason === 'object' && 'name' in reason ? String(reason.name) : '';
      if (name === 'NotAllowedError') {
        // 等待用户点击不属于线路连接超时。
        if (startupTimerRef.current) clearTimeout(startupTimerRef.current);
        showHint('点击画面中的播放按钮开始观看');
      } else if (fromClick && name !== 'AbortError') {
        showHint('视频尚未就绪，请稍候或检测其他线路');
      }
    });
  };

  // 片段缓存开启时调大 hls.js 自身缓冲，缓冲之外的空窗由预取器补齐
  const buildHlsConfig = (): Partial<HlsConfig> => {
    const p = propsRef.current;
    const cacheSettings = loadCacheSettings();
    const cacheEnabled = cacheSettings.enabled && !!p.episodeKey;
    return {
      debug: false,
      enableWorker: true,
      backBufferLength: 90,
      maxBufferLength: cacheEnabled ? 120 : 30,
      maxMaxBufferLength: cacheEnabled ? 600 : 60,
      maxBufferSize: (cacheEnabled ? 90 : 30) * 1000 * 1000,
      maxBufferHole: 0.5,
      fragLoadingMaxRetry: 6,
      fragLoadingRetryDelay: 1000,
      manifestLoadingMaxRetry: 3,
      manifestLoadingRetryDelay: 1000,
      startLevel: -1,
      abrEwmaDefaultEstimate: 500_000,
      appendErrorMaxRetry: 5,
      // 组合 loader：广告过滤（blockAd + KVideo 评分强度）+ 片段缓存命中（cacheEnabled）
      loader: createHlsLoader(Hls, {
        blockAd: p.adFilter,
        adFilterLevel: p.adFilterLevel,
        adContext: p.episodeKey,
        onAdFiltered: handleAdFiltered,
      }) as unknown as HlsConfig['loader'],
    };
  };

  // 当前集预取（episodeKey 缺省 = 关闭，见 ensure 内部 settings.enabled 判断）
  const ensurePrefetch = (mediaUrl: string, currentTime: number, horizonSeconds?: number) => {
    // 原生 HLS 不读取 hls.js 的分片缓存，避免重复下载争抢旧设备带宽。
    if (nativeHlsRef.current) return;
    const p = propsRef.current;
    if (!p.episodeKey) return;
    getVideoPrefetcher().ensure({
      m3u8Url: mediaUrl,
      currentTime,
      episodeKey: p.episodeKey,
      horizonSeconds,
      onProgress: (stats) => {
        // 当前集预取完成且存在下一集：用独立预取器预热下一集前 7 分钟
        if (stats.state === 'done' && p.nextUrl && p.nextEpisodeKey) {
          getNextEpisodePrefetcher().ensure({
            m3u8Url: p.nextUrl,
            currentTime: 0,
            episodeKey: p.nextEpisodeKey,
            horizonSeconds: 420,
          });
        }
      },
    });
  };

  /**
   * 初始化/切换 HLS。allowProxyFallback：直连致命网络错误（CORS/防盗链/分片被拒）时，
   * 自动改走同源 cookie 鉴权的 /api/proxy 重试一次。
   * 注意：不销毁 ArtPlayer，只销毁并重建 hls，从而保留网页全屏等播放器状态。
   */
  const setupHls = (video: HTMLVideoElement, mediaUrl: string, allowProxyFallback: boolean) => {
    nativeCleanupRef.current?.();
    nativeCleanupRef.current = null;
    if (startupTimerRef.current) clearTimeout(startupTimerRef.current);
    startupTimerRef.current = setTimeout(() => {
      if (currentMediaUrlRef.current === mediaUrl && !playbackStartedRef.current && video.readyState < 2) setError('这条线路连接超时，请检测或选择其他线路');
    }, 16000);
    hlsRef.current?.destroy();
    currentMediaUrlRef.current = mediaUrl;
    const nativeMimeSupport = video.canPlayType('application/vnd.apple.mpegurl') ||
      video.canPlayType('application/x-mpegURL');
    const engine = getHlsPlaybackEngine(Hls.isSupported(), nativeMimeSupport, prefersNativeHls(navigator.userAgent, navigator.maxTouchPoints));
    if (engine === 'native') {
      nativeHlsRef.current = true;
      const filteredProxy = propsRef.current.adFilter && allowProxyFallback && !mediaUrl.startsWith('/api/proxy');
      const nativeUrl = filteredProxy
        ? `${proxyBaseForAdFilter(true, propsRef.current.episodeKey, propsRef.current.adFilterLevel)}${encodeURIComponent(mediaUrl)}`
        : mediaUrl;
      const fallbackPlayback = () => {
        if (filteredProxy) {
          showHint('过滤代理不可用，尝试原生直连；本次直连无法过滤切片广告');
          setupHls(video, mediaUrl, false);
          return;
        }
        if (allowProxyFallback && !mediaUrl.startsWith('/api/proxy')) {
          showHint('直连失败，改用代理重试...');
          setupHls(video, `${proxyBaseForAdFilter(propsRef.current.adFilter, propsRef.current.episodeKey, propsRef.current.adFilterLevel)}${encodeURIComponent(mediaUrl)}`, false);
        } else {
          setError('视频播放失败，请尝试其他视频源');
        }
      };
      video.addEventListener('error', fallbackPlayback, { once: true });
      nativeCleanupRef.current = () => video.removeEventListener('error', fallbackPlayback);
      video.removeAttribute('crossorigin');
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.preload = 'metadata';
      video.src = nativeUrl;
      video.load();
      requestPlayback(video);
      return;
    }
    if (engine === 'unsupported') {
      nativeHlsRef.current = false;
      setError('此浏览器不支持 HLS 视频播放');
      return;
    }
    nativeHlsRef.current = false;
    const hls = new Hls(buildHlsConfig());
    hlsRef.current = hls;

    hls.loadSource(mediaUrl);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, async () => {
      recoveryRef.current?.markHealthy();
      // 预取锚点：恢复进度时直接取恢复目标。赋值后 video.currentTime 未必立刻反映
      // （Safari 系），而 ensure 是以「锚点未变」为前提复用 parsing 中的运行的——
      // 这里读到旧值会把窗口建在片头，且白等一次纠错重建。
      let prefetchAnchor = video.currentTime;
      // 进度恢复（每集一次）：优先 URL position，其次 IndexedDB 记录
      if (!restoredRef.current) {
        restoredRef.current = true;
        try {
          const saved = (await propsRef.current.getRestorePosition?.()) ?? 0;
          const duration = artRef.current?.duration || 0;
          if (saved > 10 && duration > 0 && saved < duration - 2) {
            if (artRef.current) artRef.current.currentTime = saved;
            prefetchAnchor = saved;
            showHint(`已从 ${formatTime(saved)} 继续播放`);
          }
        } catch { /* 忽略恢复失败 */ }
      }
      // 新集立即预取（否则要等 timeupdate 的 30s 节流，起播初期无缓存）
      ensurePrefetch(mediaUrl, prefetchAnchor);
      requestPlayback(video);
    });
    // 播放链路恢复（FRAG_LOADED / MANIFEST_PARSED）：静默窗外清零连续失败计数
    hls.on(Hls.Events.FRAG_LOADED, () => recoveryRef.current?.markHealthy());
    // 分片真正进入 MSE buffer 才算媒体恢复：此时视频轨可渲染，错误态可解除
    hls.on(Hls.Events.FRAG_BUFFERED, () => {
      mediaHealthyRef.current = true;
    });

    hls.on(Hls.Events.ERROR, (_evt, data) => {
      if (!data.fatal) return;
      const recovery = recoveryRef.current;
      if (!recovery) return;
      const decision = recovery.onFatal(data.type, data.details);
      switch (decision.action) {
        case 'ignore':
          break;
        case 'retry': {
          // 前两次重试保留直连；达到退避阈值或清单级错误时升级为代理形式
          // （同源 cookie 鉴权，规避 CORS/防盗链/分片被拒）
          if (
            allowProxyFallback &&
            !mediaUrl.startsWith('/api/proxy') &&
            (decision.attempt >= 2 || data.details === 'manifestLoadError')
          ) {
            showHint('直连失败，改用代理重试...');
            const proxyUrl = `${proxyBaseForAdFilter(propsRef.current.adFilter, propsRef.current.episodeKey, propsRef.current.adFilterLevel)}${encodeURIComponent(mediaUrl)}`;
            setupHls(video, proxyUrl, false);
            return;
          }
          showHint(`${decision.reason}（第 ${decision.attempt} 次）...`);
          recovery.schedule(decision.delayMs, () => hls.startLoad());
          break;
        }
        case 'recover-media': {
          showHint(`${decision.reason}（第 ${decision.attempt} 次）...`);
          if (decision.swapAudio) hls.swapAudioCodec?.();
          hls.recoverMediaError();
          break;
        }
        case 'switch-source': {
          // 覆盖播放开始后的场景：起播失败走 setError 遮罩；
          // 播放中失败走回调弹换源面板（父级未提供回调时同样 setError）
          const message = `${describeHlsError(data.type, data.details)}：${decision.reason}`;
          if (playbackStartedRef.current) {
            showHint(message);
            propsRef.current.onRequestSwitchSource?.(decision.reason);
          } else {
            setError(`视频加载失败，${message}，请尝试其他视频源`);
          }
          break;
        }
      }
    });
  };

  /** 换集：重置每集状态并切换到新 HLS 源（不重建 ArtPlayer）。 */
  const loadEpisode = (targetUrl: string) => {
    if (!targetUrl) return;
    mediaHealthyRef.current = true;
    playbackStartedRef.current = false;
    videoErrorRetryUsedRef.current = false;
    restoredRef.current = false;
    lastPrefetchEnsureRef.current = 0;
    recoveryRef.current?.dispose();
    recoveryRef.current = new PlaybackRecovery();
    // 换集时清掉上一集的预取窗口，避免带宽被旧集占用
    getVideoPrefetcher().stop();
    setError('');
    setShowPoster(true);
    setIsStalled(false);
    resolutionLabelRef.current = '';
    setResolutionLabel('');
    setResolutionVisible(false);
    setAdBadge('');
    adTotalRef.current = { segments: 0, seconds: 0 };
    const art = artRef.current;
    if (!art) return;
    setupHls(art.video, targetUrl, true);
  };

  // —— 创建播放器（仅一次，挂载即创建） ——
  useEffect(() => {
    if (!containerRef.current || !propsRef.current.url) return;
    const initialUrl = propsRef.current.url;

    // 初始化每集状态
    mediaHealthyRef.current = true;
    playbackStartedRef.current = false;
    videoErrorRetryUsedRef.current = false;
    restoredRef.current = false;
    recoveryRef.current = new PlaybackRecovery();
    endedRef.current = false;

    let lastSave = 0;

    const art = new Artplayer({
      container: containerRef.current,
      url: initialUrl,
      type: 'm3u8',
      volume: 0.8,
      autoplay: true,
      pip: true,
      autoMini: true,
      screenshot: true,
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      miniProgressBar: true,
      mutex: true,
      backdrop: true,
      playsInline: true,
      airplay: true,
      hotkey: false,
      theme: '#c6ef49',
      lang: navigator.language.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en',
      moreVideoAttr: { playsInline: true },
      customType: {
        m3u8: (video: HTMLVideoElement, mediaUrl: string) => {
          setupHls(video, mediaUrl, true);
        },
      },
    });
    artRef.current = art;
    propsRef.current.onRegisterRemoteControls?.({
      togglePlayback: () => art.toggle(),
      seekBy: (seconds) => {
        const duration = Number.isFinite(art.duration) ? art.duration : Number.POSITIVE_INFINITY;
        art.currentTime = Math.max(0, Math.min(duration, art.currentTime + seconds));
      },
      toggleFullscreen: () => { art.fullscreen = !art.fullscreen; },
    });
    art.on('video:loadedmetadata', () => {
      // ArtPlayer 运行时支持 title 选项（类型定义未覆盖），用于界面标题展示
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (art as any).title = propsRef.current.title;
      } catch { /* 忽略 */ }
      const label = formatResolution(art.video.videoWidth, art.video.videoHeight);
      if (label) flashResolutionBadge(label);
    });

    art.on('video:resize', () => {
      const label = formatResolution(art.video.videoWidth, art.video.videoHeight);
      if (label) flashResolutionBadge(label);
    });

    art.on('video:playing', () => {
      if (startupTimerRef.current) clearTimeout(startupTimerRef.current);
      playbackStartedRef.current = true;
      setShowPoster(false);
      setIsStalled(false);
      if (nativeHlsRef.current) mediaHealthyRef.current = true;
      if (!resolutionLabelRef.current) {
        const label = formatResolution(art.video.videoWidth, art.video.videoHeight);
        if (label) flashResolutionBadge(label);
      }
      // 仅在媒体真正恢复（有分片进入 buffer）后清错误遮罩：
      // 否则「视频轨挂了、音频轨先播出来」时会清掉遮罩，留下黑屏假死态
      if (mediaHealthyRef.current) setError('');
    });
    art.on('video:error', () => {
      mediaHealthyRef.current = false;
      if (nativeHlsRef.current) return;
      // 起播阶段的 video 元素级错误（MSE/解码偶发失败）：重建一次播放链路自愈，
      // 而不是直接钉死错误遮罩——重建后视频轨重新 append，黑屏有声即可解除
      if (!playbackStartedRef.current && !videoErrorRetryUsedRef.current) {
        videoErrorRetryUsedRef.current = true;
        showHint('播放异常，正在重试...');
        setupHls(art.video, currentMediaUrlRef.current, true);
        return;
      }
      setError('视频播放失败，请尝试其他视频源');
    });
    art.on('video:timeupdate', () => {
      const now = Date.now();
      if (now - lastSave > 5000) {
        lastSave = now;
        propsRef.current.onTimeUpdate?.(art.currentTime, art.duration);
      }
      // 每 30s 续跑一次前向预取窗口（ensure 幂等，窗口未覆盖足够余量才会重建）
      if (now - lastPrefetchEnsureRef.current > 30_000) {
        lastPrefetchEnsureRef.current = now;
        // 用 currentMediaUrlRef（代理回退后的实际地址）：否则预取的 key 与
        // loader 读取的 key 不一致，缓存永不命中且直连 fetch 白耗流量
        ensurePrefetch(currentMediaUrlRef.current, art.currentTime);
      }
    });
    art.on('video:seeked', () => {
      ensurePrefetch(currentMediaUrlRef.current, art.currentTime);
    });
    art.on('video:pause', () => {
      propsRef.current.onPause?.(art.currentTime, art.duration);
      // 暂停 = 预取黄金窗口：解除限速并无限铺满整集（用户主动行为，带宽占用可接受）
      // waiting 触发的限速在此解除，否则黄金窗口会被 500ms 轮询冻结
      getVideoPrefetcher().setThrottled(false);
      ensurePrefetch(currentMediaUrlRef.current, art.currentTime, 0);
    });
    art.on('video:waiting', () => {
      // 卡顿：预取临时让出带宽给播放
      getVideoPrefetcher().setThrottled(true);
    });
    art.on('video:playing', () => {
      getVideoPrefetcher().setThrottled(false);
    });
    art.on('video:ended', () => {
      endedRef.current = true;
      propsRef.current.onEnded?.();
    });

    // —— 键盘快捷键（旧版 hotkey:false + 自定义逻辑的移植） ——
    const shortcuts = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // 输入框或按钮获得焦点时不劫持按键：否则空格会吞掉按钮的默认激活
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.closest('button')) return;
      const current = artRef.current;
      if (!current) return;
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); return; } // 由父层处理集数切换
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); return; }
      switch (e.key) {
        case 'ArrowLeft':
          if (current.currentTime > 5) { current.currentTime -= 5; showHint('快退 5s'); e.preventDefault(); }
          break;
        case 'ArrowRight':
          if (current.duration - current.currentTime > 5) { current.currentTime += 5; showHint('快进 5s'); e.preventDefault(); }
          break;
        case 'ArrowUp':
          if (current.volume < 1) { current.volume = Math.min(1, current.volume + 0.1); showHint(`音量 ${Math.round(current.volume * 100)}%`); e.preventDefault(); }
          break;
        case 'ArrowDown':
          if (current.volume > 0) { current.volume = Math.max(0, current.volume - 0.1); showHint(`音量 ${Math.round(current.volume * 100)}%`); e.preventDefault(); }
          break;
        case ' ':
          current.toggle(); showHint('播放/暂停'); e.preventDefault();
          break;
        case 'f': case 'F':
          current.fullscreen = !current.fullscreen; e.preventDefault();
          break;
      }
    };
    document.addEventListener('keydown', shortcuts);

    // —— 移动端长按 3 倍速 ——
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let isLongPress = false;
    let originalRate = 1.0;
    const el = containerRef.current;

    const onTouchStart = (e: TouchEvent) => {
      if (art.video?.paused) return;
      // 已有触控在处理时忽略新手指：否则第二指会把 originalRate 捕获成 3.0，
      // 松手后倍速永久卡在 3x；旧定时器句柄也会被覆盖成无法清除的幽灵触发
      if (isLongPress || longPressTimer) return;
      // 控制栏 / 设置面板上的长按不触发倍速（按住进度条拖动、长按倍速菜单项会误触）
      if ((e.target as HTMLElement).closest?.('.art-controls, .art-settings')) return;
      originalRate = art.video.playbackRate;
      longPressTimer = setTimeout(() => {
        if (art.video?.paused) return;
        art.video.playbackRate = 3.0;
        isLongPress = true;
        showHint('3 倍速');
      }, 500);
    };
    const onTouchEnd = () => {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      if (isLongPress) {
        art.video.playbackRate = originalRate;
        isLongPress = false;
        showHint(`${originalRate} 倍速`);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (isLongPress) e.preventDefault();
    };
    // ArtPlayer 的 contextmenu 组件只在桌面端初始化（移动端构造函数里跳过 init），
    // 长按倍速因而会连带呼出系统原生菜单/气泡。播放器表面没有可用的原生菜单，统一抑制
    const onContextMenu = (e: Event) => e.preventDefault();
    el?.addEventListener('touchstart', onTouchStart, { passive: false });
    el?.addEventListener('touchend', onTouchEnd);
    el?.addEventListener('touchcancel', onTouchEnd);
    el?.addEventListener('touchmove', onTouchMove, { passive: false });
    el?.addEventListener('contextmenu', onContextMenu);

    // 吸收自 KVideo useStallDetection：播放中 currentTime 停滞超过 350ms 时轻量提示缓冲
    let lastObservedTime = 0;
    let lastMoveAt = Date.now();
    const stallInterval = setInterval(() => {
      const video = art.video;
      if (!video || video.paused || video.ended || !playbackStartedRef.current) {
        lastObservedTime = video?.currentTime ?? 0;
        lastMoveAt = Date.now();
        setIsStalled(false);
        return;
      }
      if (video.currentTime !== lastObservedTime) {
        lastObservedTime = video.currentTime;
        lastMoveAt = Date.now();
        setIsStalled(false);
      } else if (Date.now() - lastMoveAt > 350) {
        setIsStalled(true);
      }
    }, 150);

    // 卸载与页面隐藏时保存进度
    const saveOnHide = () => {
      if (document.visibilityState === 'hidden') {
        propsRef.current.onPause?.(art.currentTime, art.duration);
      }
    };
    document.addEventListener('visibilitychange', saveOnHide);

    return () => {
      clearInterval(stallInterval);
      // 卸载前刷一次最终进度，避免丢失最后几秒。
      // 已自然播完的集数不回写，避免覆盖 onEnded 里清除的「已看完」记录
      if (!endedRef.current) {
        try {
          propsRef.current.onPause?.(art.currentTime, art.duration);
        } catch { /* 忽略 */ }
      }
      document.removeEventListener('keydown', shortcuts);
      document.removeEventListener('visibilitychange', saveOnHide);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      if (resTimerRef.current) clearTimeout(resTimerRef.current);
      if (adBadgeTimerRef.current) clearTimeout(adBadgeTimerRef.current);
      el?.removeEventListener('touchstart', onTouchStart);
      el?.removeEventListener('touchend', onTouchEnd);
      el?.removeEventListener('touchcancel', onTouchEnd);
      el?.removeEventListener('touchmove', onTouchMove);
      el?.removeEventListener('contextmenu', onContextMenu);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      nativeCleanupRef.current?.();
      if (startupTimerRef.current) clearTimeout(startupTimerRef.current);
      recoveryRef.current?.dispose();
      getVideoPrefetcher().stop();
      propsRef.current.onRegisterRemoteControls?.(null);
      art.destroy();
      artRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // —— 换集：仅切换 HLS 源，不重建播放器（保留网页全屏等状态） ——
  const firstUrlRef = useRef(true);
  useEffect(() => {
    // 挂载时的首次由创建 effect 的 customType 触发，跳过避免重复加载
    if (firstUrlRef.current) { firstUrlRef.current = false; return; }
    loadEpisode(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // —— 广告过滤开关或强度变化：重建 HLS loader（无需重建整个播放器） ——
  const firstAdFilterRef = useRef(true);
  useEffect(() => {
    if (firstAdFilterRef.current) { firstAdFilterRef.current = false; return; }
    if (artRef.current && hlsRef.current) {
      // 用当前实际媒体地址：代理回退生效时切广告过滤不应跳回直连形式
      loadEpisode(currentMediaUrlRef.current || propsRef.current.url);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adFilter, adFilterLevel]);

  return (
    <div
      className="relative w-full h-full"
      onPointerMove={() => {
        if (!showPoster && !error) flashResolutionBadge();
      }}
    >
      <div ref={containerRef} className="w-full h-full" style={{ WebkitTouchCallout: 'none' }} />
      {showPoster && !error && (
        <div
          className="absolute inset-0 bg-[#07090b] pointer-events-none"
          style={{
            backgroundImage: 'url(/player-poster.svg?v=3)',
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            backgroundRepeat: 'no-repeat',
          }}
        >
          <button
            type="button"
            className="pointer-events-auto absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 inline-flex items-center gap-2 rounded-full bg-accent px-7 py-3.5 text-on-accent font-bold tracking-tight shadow-[0_14px_40px_rgba(198,239,73,0.32)] transition-transform hover:scale-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            onClick={() => {
              const video = artRef.current?.video as HTMLVideoElement | undefined;
              if (!video) return;
              requestPlayback(video, true);
            }}
            aria-label="播放视频"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.1-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
            </svg>
            立即播放
          </button>
        </div>
      )}
      {/* 精细卡顿缓冲指示（KVideo useStallDetection） */}
      {isStalled && !showPoster && !error && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex items-center gap-2.5 rounded-full bg-black/65 px-4 py-2 text-xs text-white/90 backdrop-blur-md border border-white/15 shadow-xl">
            <span className="h-3.5 w-3.5 rounded-full border-2 border-white/25 border-t-[#c6ef49] animate-spin" />
            正在缓冲…
          </div>
        </div>
      )}
      {/* 分辨率自动徽章（KVideo useResolutionBadge） */}
      {resolutionLabel && !showPoster && !error && (
        <div
          className={`pointer-events-none absolute top-3.5 left-3.5 rounded-full border border-white/15 bg-black/55 px-2.5 py-1 text-[10px] font-semibold tracking-wider text-white/95 backdrop-blur-md transition-opacity duration-300 ${
            resolutionVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {resolutionLabel}
        </div>
      )}
      {/* 广告拦截统计徽章 */}
      {adBadge && !error && (
        <div className="pointer-events-none absolute top-3.5 right-3.5 inline-flex items-center gap-1.5 rounded-full border border-[#c6ef49]/40 bg-black/65 px-3 py-1 text-[11px] font-medium text-[#d8f686] backdrop-blur-md shadow-lg">
          <span className="h-1.5 w-1.5 rounded-full bg-[#c6ef49]" />
          {adBadge}
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#07090b]/88 backdrop-blur-sm p-4 text-center">
          <p className="text-danger text-sm font-medium">{error}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button className="btn-ghost text-xs" onClick={() => loadEpisode(propsRef.current.url)}>
              重试当前线路
            </button>
            {onRequestSwitchSource && <button className="btn-primary text-xs" onClick={() => onRequestSwitchSource('当前线路播放失败')}>检测其他线路</button>}
          </div>
        </div>
      )}
      {hint && (
        <div className="absolute top-12 left-1/2 -translate-x-1/2 bg-black/75 border border-white/10 text-white text-xs px-3.5 py-1.5 rounded-full backdrop-blur-md pointer-events-none">
          {hint}
        </div>
      )}
      {autoplayNext && !error && !showPoster && (
        <div className="absolute bottom-16 right-3 text-[10px] text-white/75 bg-black/55 border border-white/10 px-2.5 py-1 rounded-full backdrop-blur-sm pointer-events-none">
          自动连播
        </div>
      )}
    </div>
  );
}
