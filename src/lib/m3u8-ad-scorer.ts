/**
 * 多维 HLS 切片广告评分检测引擎（吸收并优化自 KVideo 的 m3u8-ad-* 体系）
 *
 * 与原有确定性规则（URL 标记 / 重复路径签名 / 长片间超短中插 / 片头短组）互补：
 * 1. 基于最大正片分片块学习主片模式（origin、路径前缀、文件名前缀、平均分片时长、时间网格）。
 * 2. 对每个 DISCONTINUITY 分块计算可疑分：
 *    - #EXT-X-CUE-OUT / #EXT-X-CUE-IN 标签（+10）
 *    - 非均匀、非主片等长的重复时长签名（+10）
 *    - 广告路径关键词（advert / preroll / midroll / postroll / dai / vast / ima / adjump / commercial / sponsor，每片 +2.5）
 *    - 目录前缀偏离主片（全组偏离 +5）或 Origin 偏离主片（全组偏离 +3.5）
 *    - 文件名前缀模式偏离（全组偏离 +1.5）
 *    - 平均分片时长异常（短块 <0.6x 或 >1.8x 主片均值，+1.5）
 *    - 帧率时间网格异常（主片非 NTSC 但短块命中 30fps/29.97fps 网格，或主片 24fps 网格而短块为纯整数秒，+3.5）
 * 3. 安全保护阀：
 *    - 仅作用于含 #EXT-X-ENDLIST 的 VOD 清单（避免误杀直播流）。
 *    - 绝不删除最大主片块。
 *    - 遇到 rycjapi / dytt 式「周期性同构多分组封装」时自动跳过位置/结构类低置信评分，避免误删正片。
 *    - 保留被剔除块内的 #EXT-X-KEY / #EXT-X-MAP，避免后续正片无法解密或初始化。
 */

export type AdFilterLevel = 'conservative' | 'balanced' | 'aggressive';

export interface AdSegment {
  url: string;
  duration: number;
  lineIndex: number;
}

export interface AdBlock {
  segments: AdSegment[];
  startLineIndex: number;
  endLineIndex: number;
  /** 组前 #EXT-X-DISCONTINUITY 行下标，首组为 -1 */
  discLineIndex: number;
  hasCueTag: boolean;
}

export interface MainPattern {
  filenameRegex: RegExp | null;
  avgDuration: number;
  commonPrefix: string;
  pathPrefix: string;
  origin: string;
  usesNtscLikeGrid: boolean;
  usesFilm24LikeGrid: boolean;
}

export interface ScoredAdResult {
  playlist: string;
  removedBlocks: number;
  removedSegments: number;
  removedSeconds: number;
  reasons: string[];
}

export type AdFilterResult = ScoredAdResult;

export const AD_PATH_KEYWORDS = [
  'advert',
  'preroll',
  'midroll',
  'postroll',
  'dai',
  'vast',
  'ima',
  'adjump',
  'commercial',
  'sponsor',
  '/ads/',
  '/ad/',
] as const;

export const AD_SCORE_THRESHOLDS: Record<AdFilterLevel, number> = {
  conservative: 10,
  balanced: 5,
  aggressive: 3,
};

const NTSC_LIKE_MS_FRACTIONS = new Set([
  33, 67, 133, 167, 233, 267, 333, 367, 433, 467,
  533, 567, 633, 667, 733, 767, 833, 867, 933, 967,
]);

const FILM_24_LIKE_MS_FRACTIONS = new Set([2, 4, 6, 8, 12, 16, 20, 24]);

function msFraction(duration: number): number {
  const frac = Math.abs(duration - Math.trunc(duration));
  return Math.round(frac * 1000) % 1000;
}

function matchingRatio(samples: AdSegment[], set: Set<number>): number {
  if (samples.length === 0) return 0;
  let hits = 0;
  for (const s of samples) {
    if (set.has(msFraction(s.duration))) hits += 1;
  }
  return hits / samples.length;
}

function hasDominantNtscLikeGrid(samples: AdSegment[]): boolean {
  return samples.length >= 4 && matchingRatio(samples, NTSC_LIKE_MS_FRACTIONS) > 0.3;
}

function hasDominantFilm24LikeGrid(samples: AdSegment[]): boolean {
  return samples.length >= 4 && matchingRatio(samples, FILM_24_LIKE_MS_FRACTIONS) > 0.35;
}

function isSmallNtscLikeBlock(samples: AdSegment[]): boolean {
  return (
    samples.length >= 2 &&
    samples.length <= 10 &&
    matchingRatio(samples, NTSC_LIKE_MS_FRACTIONS) >= 0.8
  );
}

function isSmallIntegerDurationBlock(samples: AdSegment[]): boolean {
  if (samples.length < 2 || samples.length > 10) return false;
  let integers = 0;
  for (const s of samples) {
    if (msFraction(s.duration) === 0) integers += 1;
  }
  return integers >= 2 && integers / samples.length >= 0.75;
}

/** 解包本站代理 URL（/api/proxy?url=...），确保评分拿到真实上游路径与文件名 */
export function unwrapProxyTarget(url: string): string {
  const trimmed = url.trim();
  if (!trimmed.includes('/api/proxy') && !trimmed.includes('/api/live/stream')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, 'https://libretv.invalid');
    const target = parsed.searchParams.get('url');
    return target ? target : trimmed;
  } catch {
    return trimmed;
  }
}

export function extractSegmentFilename(url: string): string {
  try {
    const unwrapped = unwrapProxyTarget(url);
    const path = unwrapped.includes('://') ? new URL(unwrapped).pathname : unwrapped;
    return path.split('/').pop()?.split('?')[0] || '';
  } catch {
    return url.split('/').pop()?.split('?')[0] || '';
  }
}

export function extractSegmentLocation(url: string): { origin: string; pathPrefix: string } {
  try {
    const unwrapped = unwrapProxyTarget(url);
    const parsed = unwrapped.includes('://') ? new URL(unwrapped) : null;
    const path = parsed?.pathname || unwrapped;
    const lastSlash = path.lastIndexOf('/');
    return {
      origin: parsed?.origin || '',
      pathPrefix: lastSlash >= 0 ? path.substring(0, lastSlash + 1) : '',
    };
  } catch {
    const lastSlash = url.lastIndexOf('/');
    return {
      origin: '',
      pathPrefix: lastSlash >= 0 ? url.substring(0, lastSlash + 1) : '',
    };
  }
}

function findCommonPrefix(strings: string[]): string {
  if (strings.length < 2) return '';
  let prefix = '';
  const first = strings[0];
  for (let i = 0; i < first.length; i += 1) {
    const ch = first[i];
    if (!strings.every((s) => s[i] === ch)) break;
    prefix += ch;
  }
  return prefix;
}

/** 按 #EXT-X-DISCONTINUITY 把播放列表拆分为分片块 */
export function parseAdBlocks(lines: string[]): AdBlock[] {
  const blocks: AdBlock[] = [];
  let current: AdBlock = {
    segments: [],
    startLineIndex: 0,
    endLineIndex: 0,
    discLineIndex: -1,
    hasCueTag: false,
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();

    if (line.startsWith('#EXT-X-CUE-OUT') || line.startsWith('#EXT-X-CUE-IN')) {
      current.hasCueTag = true;
    }

    if (line === '#EXT-X-DISCONTINUITY') {
      if (current.segments.length > 0) {
        current.endLineIndex = i - 1;
        blocks.push(current);
      }
      current = {
        segments: [],
        startLineIndex: i + 1,
        endLineIndex: 0,
        discLineIndex: i,
        hasCueTag: false,
      };
      continue;
    }

    if (!line.startsWith('#EXTINF:')) continue;
    const match = line.match(/^#EXTINF:([\d.]+)/);
    const duration = match ? Number.parseFloat(match[1]) || 0 : 0;
    // 跳过 EXTINF 与 URL 之间可能夹杂的注释/标签
    let segIdx = i + 1;
    while (segIdx < lines.length && lines[segIdx].trim() === '') segIdx += 1;
    const segUrl = lines[segIdx]?.trim();
    if (segUrl && !segUrl.startsWith('#')) {
      current.segments.push({ url: segUrl, duration, lineIndex: segIdx });
    }
  }

  if (current.segments.length > 0) {
    current.endLineIndex = lines.length - 1;
    blocks.push(current);
  }

  return blocks;
}

/** 从分片最多的主块学习正片特征 */
export function learnMainPattern(blocks: AdBlock[]): MainPattern {
  const mainBlock =
    blocks.length > 0
      ? blocks.reduce((largest, b) => (b.segments.length > largest.segments.length ? b : largest))
      : null;

  if (!mainBlock || mainBlock.segments.length === 0) {
    return {
      filenameRegex: null,
      avgDuration: 0,
      commonPrefix: '',
      pathPrefix: '',
      origin: '',
      usesNtscLikeGrid: false,
      usesFilm24LikeGrid: false,
    };
  }

  const filenames = mainBlock.segments.map((s) => extractSegmentFilename(s.url));
  const commonPrefix = findCommonPrefix(filenames);
  const totalDuration = mainBlock.segments.reduce((sum, s) => sum + s.duration, 0);
  const avgDuration = totalDuration / mainBlock.segments.length;
  const escaped = commonPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filenameRegex = commonPrefix.length >= 2 ? new RegExp(`^${escaped}`) : null;
  const loc = extractSegmentLocation(mainBlock.segments[0].url);

  return {
    filenameRegex,
    avgDuration,
    commonPrefix,
    ...loc,
    usesNtscLikeGrid: hasDominantNtscLikeGrid(mainBlock.segments),
    usesFilm24LikeGrid: hasDominantFilm24LikeGrid(mainBlock.segments),
  };
}

/** 识别非均匀、非主片等长的重复时长签名块（典型反复插入的同一支广告） */
export function findDuplicateSignatureBlockIndices(blocks: AdBlock[]): Set<number> {
  const duplicateIndices = new Set<number>();
  if (blocks.length < 2) return duplicateIndices;

  let mainBlockIndex = 0;
  let maxSegments = 0;
  blocks.forEach((block, index) => {
    if (block.segments.length > maxSegments) {
      maxSegments = block.segments.length;
      mainBlockIndex = index;
    }
  });

  const mainSegments = blocks[mainBlockIndex]?.segments ?? [];
  const mainAvgDuration =
    mainSegments.length > 0
      ? mainSegments.reduce((sum, s) => sum + s.duration, 0) / mainSegments.length
      : 0;

  const signatureMap = new Map<string, number[]>();
  blocks.forEach((block, index) => {
    if (block.segments.length < 3 || block.segments.length > 15) return;

    const firstDur = block.segments[0].duration;
    const isUniform = block.segments.every((s) => Math.abs(s.duration - firstDur) < 0.005);
    const matchesMainDur = mainAvgDuration > 0 && Math.abs(firstDur - mainAvgDuration) < 0.05;
    if (isUniform && matchesMainDur) return;

    const signature = block.segments.map((s) => s.duration.toFixed(3)).join(',');
    const list = signatureMap.get(signature) ?? [];
    list.push(index);
    signatureMap.set(signature, list);
  });

  const maxOccurrences = Math.max(2, Math.floor(blocks.length * 0.3));
  signatureMap.forEach((indices) => {
    if (indices.length < 2 || indices.length > maxOccurrences) return;
    for (const index of indices) {
      if (index !== mainBlockIndex && blocks[index].segments.length < maxSegments * 0.8) {
        duplicateIndices.add(index);
      }
    }
  });

  return duplicateIndices;
}

/** 判断整条列表是否为周期性同构多分组封装（如 rycjapi / dytt），避免启发式误杀正片 */
function isUniformChunkedPackaging(blocks: AdBlock[]): boolean {
  if (blocks.length < 4) return false;
  const sizes = blocks.map((b) => b.segments.length).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  // 绝大部分分块都很短（<= 20 片）且中位数 <= 10，典型按固定片数切块封装
  const smallBlocks = sizes.filter((s) => s <= Math.max(10, median * 2)).length;
  return median <= 10 && smallBlocks / sizes.length >= 0.75;
}

/**
 * 2026-12 跨采集站实测捕获的高置信度广告时长签名：
 * - iKun / 魔都资源共用：3.000,3.000,5.000,3.000,3.000,0.640（17.64s）
 * - 360 资源：5.000,5.000,5.000,2.567（17.57s）
 */
const KNOWN_AD_DURATION_SIGNATURES = new Set([
  '3.000,3.000,5.000,3.000,3.000,0.640',
  '5.000,5.000,5.000,2.567',
]);

/** 判断是否只是普通单调路径目录切换（同一批正片分片存放在相邻路径或仅域名负载均衡） */
function scoreBlockDetails(
  block: AdBlock,
  mainPattern: MainPattern,
  isDuplicateSignature: boolean,
  allowHeuristic: boolean,
  extraKeywords: readonly string[] = []
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  if (block.hasCueTag) {
    return { score: 10, reasons: ['CUE-OUT/IN 广告标签'] };
  }
  if (isDuplicateSignature) {
    return { score: 10, reasons: ['重复时长签名广告'] };
  }
  const blockDurSig = block.segments.map((s) => s.duration.toFixed(3)).join(',');
  if (KNOWN_AD_DURATION_SIGNATURES.has(blockDurSig)) {
    return { score: 10, reasons: ['已知采集站广告时长指纹'] };
  }

  let score = 0;
  const keywords = [
    ...AD_PATH_KEYWORDS,
    ...extraKeywords.filter((k) => k.length > 2),
  ].map((k) => k.toLowerCase());

  let keywordHits = 0;
  for (const seg of block.segments) {
    const target = unwrapProxyTarget(seg.url).toLowerCase();
    if (keywords.some((kw) => target.includes(kw))) {
      keywordHits += 1;
      score += 2.5;
    }
  }
  if (keywordHits > 0) reasons.push(`广告关键词(${keywordHits}片)`);

  // 在周期性同构多分组封装下，仅保留高置信信号（CUE / 重复签名 / 广告关键词），不做位置与时长误判
  if (!allowHeuristic || block.segments.length === 0) {
    return { score, reasons };
  }

  // 1) 目录 / Origin 偏离
  if (mainPattern.pathPrefix || mainPattern.origin) {
    const locs = block.segments.map((s) => extractSegmentLocation(s.url));
    const allPathsMismatch =
      Boolean(mainPattern.pathPrefix) &&
      locs.every((loc) => loc.pathPrefix !== mainPattern.pathPrefix);
    const allOriginsMismatch =
      Boolean(mainPattern.origin) &&
      locs.every((loc) => Boolean(loc.origin) && loc.origin !== mainPattern.origin);

    if (allPathsMismatch) {
      // 单次目录切换如果块很大（> 12 片或 > 90s），可能是正片换源/换段而非插播广告
      const blockDur = block.segments.reduce((sum, s) => sum + s.duration, 0);
      if (block.segments.length <= 12 && blockDur <= 90) {
        score += 5;
        reasons.push('独立异常目录');
      } else {
        score += 2;
        reasons.push('路径前缀偏离');
      }
    } else if (allOriginsMismatch) {
      score += 3.5;
      reasons.push('异源 CDN 分片');
    }
  }

  // 2) 文件名前缀偏离
  if (mainPattern.filenameRegex) {
    const allMismatch = block.segments.every(
      (s) => !mainPattern.filenameRegex!.test(extractSegmentFilename(s.url))
    );
    if (allMismatch) {
      score += 1.5;
      reasons.push('命名模式异常');
    }
  }

  // 3) 短块平均时长偏离
  if (mainPattern.avgDuration > 0 && block.segments.length <= 6) {
    const avg = block.segments.reduce((sum, s) => sum + s.duration, 0) / block.segments.length;
    const ratio = avg / mainPattern.avgDuration;
    if (ratio < 0.6 || ratio > 1.8) {
      score += 1.5;
      reasons.push('分片时长异常');
    }
  }

  // 4) 帧率/时间网格偏离（NTSC 29.97fps vs Film 24fps vs 整数秒）
  if (!mainPattern.usesNtscLikeGrid && isSmallNtscLikeBlock(block.segments)) {
    score += 3.5;
    reasons.push('NTSC 帧率网格差异');
  } else if (mainPattern.usesFilm24LikeGrid && isSmallIntegerDurationBlock(block.segments)) {
    score += 3.5;
    reasons.push('整数时长网格差异');
  }

  return { score, reasons };
}

/**
 * 执行 KVideo 风格的多维广告块评分与剔除。
 * 默认按 `level` 阈值过滤，返回过滤后清单与详细命中统计。
 */
export function stripAdBlocksByScoring(
  m3u8Content: string,
  level: AdFilterLevel = 'balanced',
  extraKeywords: readonly string[] = []
): ScoredAdResult {
  if (!m3u8Content) {
    return { playlist: '', removedBlocks: 0, removedSegments: 0, removedSeconds: 0, reasons: [] };
  }

  const lines = m3u8Content.split(/\r?\n/);
  // 仅针对点播列表（带 #EXT-X-ENDLIST）启用多维启发式评分，保护直播流
  if (!lines.some((l) => l.trim() === '#EXT-X-ENDLIST')) {
    return {
      playlist: m3u8Content,
      removedBlocks: 0,
      removedSegments: 0,
      removedSeconds: 0,
      reasons: [],
    };
  }

  const blocks = parseAdBlocks(lines);
  if (blocks.length < 2) {
    return {
      playlist: m3u8Content,
      removedBlocks: 0,
      removedSegments: 0,
      removedSeconds: 0,
      reasons: [],
    };
  }

  let mainBlockIndex = 0;
  let maxSegments = 0;
  blocks.forEach((b, i) => {
    if (b.segments.length > maxSegments) {
      maxSegments = b.segments.length;
      mainBlockIndex = i;
    }
  });

  const mainPattern = learnMainPattern(blocks);
  const duplicates = findDuplicateSignatureBlockIndices(blocks);
  const isChunked = isUniformChunkedPackaging(blocks);
  const threshold = AD_SCORE_THRESHOLDS[level];

  const drop = new Set<number>();
  const allReasons = new Set<string>();
  let removedBlocks = 0;
  let removedSegments = 0;
  let removedSeconds = 0;

  blocks.forEach((block, index) => {
    // 绝不删除最大主片块
    if (index === mainBlockIndex) return;

    // 保守模式下对周期封装只允许 CUE/关键词/重复签名；均衡/激进也遵循相同保护避免误删正片
    const allowHeuristic = !isChunked && level !== 'conservative';
    const { score, reasons } = scoreBlockDetails(
      block,
      mainPattern,
      duplicates.has(index),
      allowHeuristic,
      extraKeywords
    );

    if (score >= threshold) {
      removedBlocks += 1;
      removedSegments += block.segments.length;
      removedSeconds += block.segments.reduce((sum, s) => sum + s.duration, 0);
      reasons.forEach((r) => allReasons.add(r));

      if (block.discLineIndex >= 0) drop.add(block.discLineIndex);
      for (let i = block.startLineIndex; i <= block.endLineIndex; i += 1) {
        const trimmed = lines[i]?.trim() ?? '';
        // 保留解密与初始化头，防止后续正片无法解密
        if (trimmed.startsWith('#EXT-X-KEY') || trimmed.startsWith('#EXT-X-MAP')) continue;
        drop.add(i);
      }
    }
  });

  if (drop.size === 0) {
    return {
      playlist: m3u8Content,
      removedBlocks: 0,
      removedSegments: 0,
      removedSeconds: 0,
      reasons: [],
    };
  }

  return {
    playlist: lines.filter((_, idx) => !drop.has(idx)).join('\n'),
    removedBlocks,
    removedSegments,
    removedSeconds,
    reasons: [...allReasons],
  };
}
