/**
 * m3u8 处理：代理路径重写与广告分片过滤
 *
 * 鉴权说明：重构后代理走同源 httpOnly cookie 鉴权，
 * hls.js 拉取重写后的分片时浏览器自动携带 cookie，无需再往 URL 上拼接 token，
 * 从根本上修复旧版「重写分片丢失鉴权参数导致 401」的问题。
 */

import { stripAdBlocksByScoring, type AdFilterLevel, type AdFilterResult } from './m3u8-ad-scorer';

export type { AdFilterLevel, AdFilterResult };

/** 点播代理地址（查询串形式，路径形式会被 EdgeOne 等网关的 URL 归一化破坏，见 proxy-handlers.ts） */
export const PROXY_BASE = '/api/proxy?url=';
/** 点播代理地址，并将用户的广告过滤偏好（及强度档位）传递到后续分片和子清单请求。 */
export function proxyBaseForAdFilter(enabled: boolean, adContext?: string, level: AdFilterLevel = 'balanced'): string {
  const context = enabled && adContext ? `&adContext=${encodeURIComponent(adContext)}` : '';
  const levelParam = enabled && level ? `&adLevel=${level}` : '';
  return `/api/proxy?adFilter=${enabled ? '1' : '0'}${levelParam}${context}&url=`;
}
/** 代理服务已按同一规则过滤时，客户端不要重复应用有时间窗的单片目规则。 */
export function isAdContextProxyUrl(url: string, adContext?: string): boolean {
  if (!adContext) return false;
  try {
    const parsed = new URL(url, documentBaseURI() || 'https://libretv.invalid');
    return (parsed.pathname === '/api/proxy' || parsed.pathname.startsWith('/api/proxy/')) &&
      parsed.searchParams.get('adFilter') === '1' &&
      parsed.searchParams.get('adContext') === adContext;
  } catch {
    return false;
  }
}
/** 直播流代理地址（查询串形式） */
export const LIVE_STREAM_BASE = '/api/live/stream?url=';

/** URI 已是本站代理地址（新旧两种形式：/api/proxy/…、/api/proxy?url=…、/api/live/stream/…、/api/live/stream?url=…）时不再二次改写 */
export function isProxiedUri(uri: string): boolean {
  return uri.startsWith('/api/proxy') || uri.startsWith('/api/live/stream');
}

/**
 * 文档基址：把本站根相对地址锚成绝对地址时使用。
 * 代理形态的地址形如 `/api/proxy?url=…`（见 PROXY_BASE），而
 * `new URL(相对串, 相对基址)` 必然抛错、只能原样返回，于是同一个分片在
 * 预取侧与播放器侧会是两个不同的字符串。SSR 下没有 document，返回
 * undefined，由调用方按「无法锚定」降级处理。
 */
export function documentBaseURI(): string | undefined {
  return typeof document === 'undefined' ? undefined : document.baseURI;
}

export function makeAbsolute(url: string, base: string | undefined): string {
  try {
    return new URL(url, base).href;
  } catch {
    return url;
  }
}

/** 将 m3u8 中的地址改写为经过本站代理的地址（分片/key/map 同样改写）。
 *  prefix 可指定代理地址基座（直播流走 /api/live/stream?url=，点播默认 /api/proxy?url=） */
export function rewriteM3u8(
  content: string,
  baseUrl: string,
  depth = 0,
  prefix: string = PROXY_BASE
): string {
  if (depth > 5) return content;
  const lines = content.split('\n');
  const out = lines.map((line) => {
    if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
      return line.replace(/(URI=")([^"]+)(")/g, (m, p1: string, uri: string, p2: string) => {
        if (isProxiedUri(uri)) return m;
        return p1 + prefix + encodeURIComponent(makeAbsolute(uri, baseUrl)) + p2;
      });
    }
    if (line.startsWith('#') || line.trim() === '') return line;
    if (isProxiedUri(line)) return line;
    return prefix + encodeURIComponent(makeAbsolute(line, baseUrl));
  });
  return out.join('\n');
}

/**
 * 片头广告段判定上限。dytt 等采集站把固定一支广告（约 15-60s，10 片左右）
 * 作为首个 DISCONTINUITY 段混入所有视频；正片分段（每段 20-40s）与其结构相同，
 * 只能靠「位于片头 + 短小 + 之后仍有分段」这三个特征保守区分，超限即不动。
 */
const LEAD_AD_MAX_SECONDS = 90;
const LEAD_AD_MAX_SEGMENTS = 20;

/**
 * 剔除 m3u8 片头插入的广告段（整段移除分片，而不是像旧实现那样删除
 * #EXT-X-DISCONTINUITY 标记——实测 dytt 源每段 PTS 基准独立跳变，删标记会让
 * hls.js 把整条流当连续时间轴，视频丢帧、音频错位，出现「只闻广告声不见其画面」）。
 *
 * 保守判定（全部满足才剔除）：
 * 0. 多分组封装下片头组与其余组同构时跳过（分组多且片头组大小≈其余组中位数 ⇒ 封装边界，以免误杀）；
 * 1. 首个分片之前存在 DISCONTINUITY（存在「片头插入段」结构）；
 * 2. 该段以下一个 DISCONTINUITY 结束，且其后仍有分段（否则无法与正片区分）；
 * 3. 段时长 ≤ 90s 且分片数 ≤ 20。
 *
 * 段内的 EXT-X-KEY / EXT-X-MAP 保留：若正片复用该解密/初始化配置，误删会导致
 * 无法解密；多声明一个 KEY 无副作用。剔除后新开头的 DISCONTINUITY（首分片之前
 * 没有「前文」）一并清掉。
 */
export function stripLeadAdGroup(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  // 多分组封装（采集站把流按固定块切分、每个衔接处都打 DISCONTINUITY）不是广告。
  // 实测两类源均在片头误删过正片：rycjapi 每组 5 片（间隙完全均匀），
  // dytt 每组多为 5 片但偶有 10/15/20 片长组（间隙不均匀，均匀性判据失灵）。
  // 两者的共性是：片头组与其余分组同构（大小一致），任何启发式都无法区分——
  // 这种情况下跳过片头剔除。仅当片头组大小明显异于其余组的中位数（疑似真插入段）才继续。
  const discIdx: number[] = [];
  for (let i = 0; i < lines.length; i++) if (isDisc(lines[i])) discIdx.push(i);
  if (discIdx.length >= 4) {
    const groupSize = (from: number, to: number) => {
      let seg = 0;
      for (let k = from; k < to; k++) if (isSegment(lines[k])) seg += 1;
      return seg;
    };
    const leadSize = groupSize(discIdx[0] + 1, discIdx[1]);
    const others: number[] = [];
    for (let g = 1; g < discIdx.length; g++) {
      others.push(groupSize(discIdx[g] + 1, g + 1 < discIdx.length ? discIdx[g + 1] : lines.length));
    }
    const sorted = [...others].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    // 与中位数偏差在阈值内视为同构（阈值下限 3 片，避免小分组时过度敏感）
    const typical = Math.abs(leadSize - median) <= Math.max(3, median * 0.5);
    if (typical) return m3u8Content; // 片头组与其余组无异 ⇒ 封装边界，跳过片头剔除
  }

  const firstDisc = discIdx[0];
  if (firstDisc === undefined) return m3u8Content;
  if (lines.slice(0, firstDisc).some(isSegment)) return m3u8Content;

  const nextDisc = discIdx.slice(1).find((i) => i > firstDisc);
  if (nextDisc === undefined) return m3u8Content;

  let seconds = 0;
  let count = 0;
  for (let i = firstDisc + 1; i < nextDisc; i++) {
    const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
    if (m) seconds += parseFloat(m[1]) || 0;
    else if (isSegment(lines[i])) count += 1;
  }
  if (count === 0 || count > LEAD_AD_MAX_SEGMENTS) return m3u8Content;
  if (seconds <= 0 || seconds > LEAD_AD_MAX_SECONDS) return m3u8Content;

  const kept = lines.filter((l, i) => {
    if (i < firstDisc || i >= nextDisc) return true;
    const t = l.trim();
    return t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP');
  });
  const out: string[] = [];
  let seenSegment = false;
  for (const l of kept) {
    if (!seenSegment && isDisc(l)) continue;
    if (isSegment(l)) seenSegment = true;
    out.push(l);
  }
  return out.join('\n');
}

/**
 * 广告分片 URL 特征。暴风等采集云把中插广告放在明显的路径里
 * （实测：`/video/adjump/time/….ts`，"adjump" = ad jump），结合 KVideo 扩展关键词
 * 与正片分片命名区分——这是比时长/位置可靠得多的识别信号。
 */
const AD_URL_PATTERN = /adjump|advert|preroll|midroll|postroll|commercial|sponsor|\/vast\/|\/ads?\//i;

/**
 * 跨影片实测确认的主流采集站广告目录（签名文件名随影片变化，但广告目录稳定）：
 * - 20260917: 360 / ikun 旧版广告目录
 * - 20261119/VD50zTBF/10069kb: iKun 2026-12 实测 17.64s 片头/中插/片尾广告
 * - 20261218/8XVYoBgJ/10123kb: 魔都资源 2026-12 实测 17.64s 中插/片尾广告
 * - 20261216/6QMSajwo: 360 资源 2026-12 实测 17.57s 中插/片尾广告
 */
const VERIFIED_AD_DIRECTORY_PATTERN =
  /\/(?:20260917\/(?:oVx7Nl6K|ApmlGtEG)(?:\/10149kb)?|20261119\/VD50zTBF\/10069kb|20261218\/8XVYoBgJ\/10123kb|20261216\/6QMSajwo)\/hls\//i;

function looksLikeAdUrl(line: string): boolean {
  const value = line.trim();
  if (AD_URL_PATTERN.test(value) || VERIFIED_AD_DIRECTORY_PATTERN.test(value)) return true;
  try {
    const url = new URL(value, 'https://libretv.invalid');
    const target = url.searchParams.get('url');
    return Boolean(target && (AD_URL_PATTERN.test(target) || VERIFIED_AD_DIRECTORY_PATTERN.test(target)));
  } catch {
    return false;
  }
}

/**
 * 按 URL 特征剔除任意位置的 DISCONTINUITY 广告段（含片头 B0、中插、片尾全覆盖）。
 * 保守判定：段内**全部分片**都命中广告 URL 特征才整段剔除——只要混入一个
 * 正片分片就放过，避免按时长猜测带来的误伤。
 * 段内 EXT-X-KEY / EXT-X-MAP 同理保留。
 */
function stripMarkedAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  const groups = scanGroups(lines, isDisc, isSegment);
  const drop = new Array<boolean>(lines.length).fill(false);
  for (const group of groups) {
    if (group.count === 0) continue;
    const segLines = lines.slice(group.start, group.end).filter(isSegment);
    if (!segLines.every(looksLikeAdUrl)) continue;
    if (group.discLine >= 0) drop[group.discLine] = true;
    for (let k = group.start; k < group.end; k++) {
      const t = lines[k].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP')) continue;
      // 首组保留清单头部标签（#EXTM3U / #EXT-X-VERSION / #EXT-X-TARGETDURATION 等）
      if (group.discLine < 0 && t.startsWith('#') && !t.startsWith('#EXTINF')) continue;
      drop[k] = true;
    }
  }
  if (!drop.some(Boolean)) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/**
 * 中插广告段的时长判定阈值。dytt 式源（正片段本身就 15~40s 交替）绝不能
 * 触发本规则，因此除了「段超短」还要求「前后邻段都足够长」——两长夹一短
 * 才视为插入广告（实测 phimgood 源：298s/1198s/2163s/1737s/588s 长正片段
 * 之间夹 4 个 15~19s 广告段）。
 */
const INTERSTITIAL_MAX_SECONDS = 30;
const INTERSTITIAL_NEIGHBOR_MIN_SECONDS = 120;

interface AdGroupScan {
  /** 组内容行区间 [start, end)，不含组前的 DISCONTINUITY 行 */
  start: number;
  end: number;
  /** 组前 DISCONTINUITY 行下标（首组为 -1） */
  discLine: number;
  seconds: number;
  count: number;
}

/** 按 DISCONTINUITY 把播放列表切成组：组 k（k≥1）前的边界行是 discIdx[k-1] */
function scanGroups(lines: string[], isDisc: (l: string) => boolean, isSegment: (l: string) => boolean): AdGroupScan[] {
  const discIdx: number[] = [];
  for (let i = 0; i < lines.length; i++) if (isDisc(lines[i])) discIdx.push(i);

  const groups: AdGroupScan[] = [];
  const bounds = [0, ...discIdx, lines.length];
  for (let k = 0; k < bounds.length - 1; k++) {
    // 组 0 从文件头开始；组 k（k≥1）跳过作为边界的 DISCONTINUITY 行
    const start = k === 0 ? 0 : bounds[k] + 1;
    const end = bounds[k + 1];
    let seconds = 0;
    let count = 0;
    for (let i = start; i < end; i++) {
      const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
      if (m) seconds += parseFloat(m[1]) || 0;
      else if (isSegment(lines[i])) count += 1;
    }
    groups.push({ start, end, discLine: k === 0 ? -1 : bounds[k], seconds, count });
  }
  return groups;
}

/**
 * 剔除反复复用同一组分片地址的短插播（含片头 / 片中 / 片尾）：
 * 仅当该组来自与占主导的正片目录不同的另一目录、时长 ≤ 30 秒、最多 8 片，
 * 且相同广告组在整条播放列表中重复出现 ≥ 2 次时才整段剔除。
 *（修复：之前排除首尾作为候选，导致「片头 + 片尾」或「中插 + 片尾」只剩 1 次候选而漏检。）
 */
function stripRepeatedInterstitialAdGroups(m3u8Content: string): string {
  const lines = m3u8Content.split('\n');
  if (!lines.some((line) => line.trim() === '#EXT-X-ENDLIST')) return m3u8Content;

  const segmentUrl = (line: string): URL | null => {
    try {
      const url = new URL(line.trim(), 'https://libretv.invalid');
      if (url.pathname === '/api/proxy' || url.pathname === '/api/live/stream') {
        const target = url.searchParams.get('url');
        if (target) return new URL(target);
      }
      return url;
    } catch {
      return null;
    }
  };
  const segments = lines.flatMap((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return [];
    const url = segmentUrl(trimmed);
    return url ? [{ directory: `${url.origin}${url.pathname.slice(0, url.pathname.lastIndexOf('/'))}`, uri: `${url.origin}${url.pathname}` }] : [];
  });
  if (!segments.length) return m3u8Content;

  const directoryCounts = new Map<string, number>();
  segments.forEach(({ directory }) => directoryCounts.set(directory, (directoryCounts.get(directory) || 0) + 1));
  const [mainDirectory, mainCount] = [...directoryCounts].sort((a, b) => b[1] - a[1])[0];
  if (mainCount / segments.length < 0.6) return m3u8Content;

  const isDisc = (line: string) => line.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (line: string) => line.trim() !== '' && !line.trim().startsWith('#');
  const groups = scanGroups(lines, isDisc, isSegment);
  const candidates = groups.flatMap((group) => {
    if (group.count < 1 || group.count > 8 || group.seconds <= 0 || group.seconds > 30) return [];
    const groupUris = lines.slice(group.start, group.end).filter(isSegment).map(segmentUrl);
    if (groupUris.some((url) => !url)) return [];
    const urls = groupUris as URL[];
    const dirs = urls.map((url) => `${url.origin}${url.pathname.slice(0, url.pathname.lastIndexOf('/'))}`);
    if (dirs[0] === mainDirectory || dirs.some((directory) => directory !== dirs[0])) return [];
    return [{ group, signature: urls.map((url) => url.href).join('\n') }];
  });
  const signatureCounts = new Map<string, number>();
  candidates.forEach(({ signature }) => signatureCounts.set(signature, (signatureCounts.get(signature) || 0) + 1));
  const confirmedSignatures = new Set(candidates
    .filter(({ signature }) => (signatureCounts.get(signature) || 0) >= 2)
    .map(({ signature }) => signature));
  const removed = candidates.filter(({ signature }) => confirmedSignatures.has(signature));
  if (!removed.length) return m3u8Content;

  const drop = new Set<number>();
  removed.forEach(({ group }) => {
    if (group.discLine >= 0) drop.add(group.discLine);
    for (let i = group.start; i < group.end; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-KEY') && !line.startsWith('#EXT-X-MAP')) drop.add(i);
    }
  });
  return lines.filter((_, index) => !drop.has(index)).join('\n');
}

/**
 * 如意资源《磐石计划：南天门》（vod_id=88825）已核对的中插：13 集均在约 02:48–02:51
 * 有一个 18–30 秒的独立分组；第 5 集从 02:50.4 开始。该源不给分片加广告 URL 标记，
 * 且普通分组结构相同，所以只在精确的来源/影片上下文中按这条已确认的时间窗过滤。
 * 若时间位置或分组结构发生变化则不处理，避免把规则扩散到其他片目。
 */
/**
 * 如意资源（builtin_ruyi / ryiplay）隐形中插广告清理：
 * 1) 保留《磐石计划：南天门》（vod_id=88825）已核对的 02:48–02:51 时间窗规则；
 * 2) 2026-12 跨剧集实测（广州风云/心诉/明日乐园/对家和我/恋爱兄妹2 等 5/7 抽样）确认：
 *    如意资源会在约 7–11 分钟位置同目录硬插一段精确时长签名 `4.000,4.000,4.000,4.000,3.000`
 *    （19.00s，MPEG-TS SDT continuity_counter 归零重置）的独立 DISCONTINUITY 块。
 *    仅在「>= 20 个分组 + 多数为 5 片封装 + 非首尾 + 精确命中 1–2 处」严格条件同时成立时剔除。
 */
function stripKnownRuyiSeriesAdGroup(m3u8Content: string, adContext?: string): string {
  const lines = m3u8Content.split('\n');
  const isDisc = (line: string) => line.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (line: string) => {
    const value = line.trim();
    return value !== '' && !value.startsWith('#');
  };
  const groups = scanGroups(lines, isDisc, isSegment);
  const drop = new Set<number>();

  // 规则 1：《磐石计划：南天门》（88825）专属精确时间窗
  if (/^builtin_ruyi:88825:\d+$/.test(adContext || '')) {
    let elapsed = 0;
    const matches: AdGroupScan[] = [];
    for (const group of groups) {
      const startsInWindow = elapsed >= 160 && elapsed <= 180;
      if (group.discLine >= 0 && startsInWindow && group.seconds >= 18 && group.seconds <= 30 && group.count >= 4 && group.count <= 8) {
        matches.push(group);
      }
      elapsed += group.seconds;
    }
    if (matches.length === 1) {
      const target = matches[0];
      drop.add(target.discLine);
      for (let i = target.start; i < target.end; i++) {
        const value = lines[i].trim();
        if (!value.startsWith('#EXT-X-KEY') && !value.startsWith('#EXT-X-MAP')) drop.add(i);
      }
    }
  }

  // 规则 2：如意资源通用 5 片封装中插精确时长指纹（4,4,4,4,3 = 19.00s）
  // 即使播放端未传入 builtin_ruyi 上下文，在符合 5 片周期性封装特征时也安全触发
  if (groups.length >= 20 && lines.some((l) => l.trim() === '#EXT-X-ENDLIST')) {
    const fiveSegGroups = groups.filter((g) => g.count === 5).length;
    if (fiveSegGroups / groups.length >= 0.7) {
      const sigMatches: AdGroupScan[] = [];
      for (let k = 1; k < groups.length - 1; k++) {
        const g = groups[k];
        if (g.discLine < 0 || g.count !== 5) continue;
        const durs: number[] = [];
        for (let i = g.start; i < g.end; i++) {
          const m = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
          if (m) durs.push(parseFloat(m[1]) || 0);
        }
        if (
          durs.length === 5 &&
          Math.abs(durs[0] - 4) < 0.005 &&
          Math.abs(durs[1] - 4) < 0.005 &&
          Math.abs(durs[2] - 4) < 0.005 &&
          Math.abs(durs[3] - 4) < 0.005 &&
          Math.abs(durs[4] - 3) < 0.005
        ) {
          sigMatches.push(g);
        }
      }
      if (sigMatches.length >= 1 && sigMatches.length <= 2) {
        for (const target of sigMatches) {
          drop.add(target.discLine);
          for (let i = target.start; i < target.end; i++) {
            const value = lines[i].trim();
            if (!value.startsWith('#EXT-X-KEY') && !value.startsWith('#EXT-X-MAP')) drop.add(i);
          }
        }
      }
    }
  }

  if (!drop.size) return m3u8Content;
  return lines.filter((_, index) => !drop.has(index)).join('\n');
}

/**
 * 剔除「长正片段之间的超短插入段」（URL 无特征的纯时长型中插广告）。
 * 判定：段时长 ≤ 30s，且前后邻段时长都 ≥ 120s。基于原始分组一次性评估，
 * 不级联；dytt 式「全片都是短段」的源因邻段不满足长段条件而完全不触发。
 * 首组交由片头启发式处理，本函数只看 k ≥ 1 的组。
 */
function stripInterstitialAdGroups(m3u8Content: string): string {
  if (!m3u8Content) return '';
  const lines = m3u8Content.split('\n');
  const isDisc = (l: string) => l.trim() === '#EXT-X-DISCONTINUITY';
  const isSegment = (l: string) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  };

  const groups = scanGroups(lines, isDisc, isSegment);
  const drop = new Array<boolean>(lines.length).fill(false);
  for (let k = 1; k < groups.length; k++) {
    const g = groups[k];
    const prev = groups[k - 1];
    const next = groups[k + 1];
    if (g.count === 0 || g.discLine < 0) continue;
    if (g.seconds <= 0 || g.seconds > INTERSTITIAL_MAX_SECONDS) continue;
    if (!prev || prev.seconds < INTERSTITIAL_NEIGHBOR_MIN_SECONDS) continue;
    if (!next || next.seconds < INTERSTITIAL_NEIGHBOR_MIN_SECONDS) continue;
    drop[g.discLine] = true;
    for (let i = g.start; i < g.end; i++) {
      const t = lines[i].trim();
      if (t.startsWith('#EXT-X-KEY') || t.startsWith('#EXT-X-MAP')) continue;
      drop[i] = true;
    }
  }
  if (!drop.some(Boolean)) return m3u8Content;
  return lines.filter((_, idx) => !drop[idx]).join('\n');
}

/** 清除首个分片之前的 DISCONTINUITY：其前没有媒体内容，标记无语义（hls.js 的 cc 从 0 开始） */
function stripLeadingDisc(content: string): string {
  const lines = content.split('\n');
  const firstSeg = lines.findIndex((l) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#');
  });
  if (firstSeg <= 0) return content;
  const kept = lines.filter((l, i) => !(i < firstSeg && l.trim() === '#EXT-X-DISCONTINUITY'));
  return kept.length === lines.length ? content : kept.join('\n');
}

/** 统计清单里的分片总数与总时长，用于计算广告拦截统计。 */
function countPlaylistSegments(m3u8Content: string): { segments: number; seconds: number } {
  let segments = 0;
  let seconds = 0;
  const lines = m3u8Content.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const match = line.match(/^#EXTINF:([\d.]+)/);
    if (match) {
      seconds += Number.parseFloat(match[1]) || 0;
    } else if (!line.startsWith('#')) {
      segments += 1;
    }
  }
  return { segments, seconds };
}

/**
 * 广告过滤总入口并附带统计结果（播放 loader 徽章反馈与测试共用）：
 * 1. 先执行已验证确定性规则（特定片目规则 → URL 特征 → 长片间超短中插 → 片头短组 → 重复目录签名）；
 * 2. 再叠加 KVideo 风格多维评分检测引擎（CUE-OUT/IN、重复时长签名、路径/域名/命名/时长/帧率网格偏离）；
 * 3. 最后清掉首分片前失去语义的 DISCONTINUITY。
 *
 * 默认档位为 'conservative' 以保持向后兼容与零误杀；播放端可按用户设置切换 'balanced' / 'aggressive'。
 */
export function analyzeAndStripAdGroups(
  m3u8Content: string,
  adContext?: string,
  level: AdFilterLevel = 'conservative'
): AdFilterResult {
  if (!m3u8Content) {
    return { playlist: '', removedBlocks: 0, removedSegments: 0, removedSeconds: 0, reasons: [] };
  }
  const before = countPlaylistSegments(m3u8Content);
  const afterDeterministic = stripLeadingDisc(
    stripRepeatedInterstitialAdGroups(
      stripLeadAdGroup(
        stripInterstitialAdGroups(
          stripMarkedAdGroups(stripKnownRuyiSeriesAdGroup(m3u8Content, adContext))
        )
      )
    )
  );
  const afterDetStats = countPlaylistSegments(afterDeterministic);
  const detRemovedSegments = Math.max(0, before.segments - afterDetStats.segments);
  const detRemovedSeconds = Math.max(0, before.seconds - afterDetStats.seconds);

  const scored = stripAdBlocksByScoring(afterDeterministic, level);
  const finalPlaylist = scored.removedBlocks > 0 ? stripLeadingDisc(scored.playlist) : afterDeterministic;

  const reasons: string[] = [];
  if (detRemovedSegments > 0) reasons.push('特征/结构广告段');
  for (const r of scored.reasons) {
    if (!reasons.includes(r)) reasons.push(r);
  }

  return {
    playlist: finalPlaylist,
    removedBlocks: (detRemovedSegments > 0 ? 1 : 0) + scored.removedBlocks,
    removedSegments: detRemovedSegments + scored.removedSegments,
    removedSeconds: Math.round((detRemovedSeconds + scored.removedSeconds) * 10) / 10,
    reasons,
  };
}

/**
 * 广告过滤总入口（播放 loader 与下载解析共用）：优先采用确定性规则，
 * 并可按需指定过滤强度档位（conservative / balanced / aggressive）。
 */
export function stripAdGroups(
  m3u8Content: string,
  adContext?: string,
  level: AdFilterLevel = 'conservative'
): string {
  return analyzeAndStripAdGroups(m3u8Content, adContext, level).playlist;
}
