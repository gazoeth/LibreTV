import { describe, expect, it } from 'vitest';
import {
  findDuplicateSignatureBlockIndices,
  learnMainPattern,
  parseAdBlocks,
  stripAdBlocksByScoring,
} from './m3u8-ad-scorer';
import { analyzeAndStripAdGroups } from './m3u8';

function makeBlock(count: number, dur: number, prefix: string, pathPrefix = '/main/hls/') {
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    lines.push(`#EXTINF:${dur.toFixed(3)},`, `https://cdn.example.com${pathPrefix}${prefix}${String(i).padStart(4, '0')}.ts`);
  }
  return lines;
}

describe('m3u8-ad-scorer (KVideo 风格多维广告检测)', () => {
  it('能正确学习主片模式（origin / pathPrefix / 文件名前缀 / 平均时长）', () => {
    const lines = [
      '#EXTM3U',
      ...makeBlock(20, 4.0, 'seg_'),
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(3, 5.0, 'ad_', '/promo/'),
      '#EXT-X-ENDLIST',
    ];
    const blocks = parseAdBlocks(lines);
    const pattern = learnMainPattern(blocks);
    expect(pattern.origin).toBe('https://cdn.example.com');
    expect(pattern.pathPrefix).toBe('/main/hls/');
    expect(pattern.avgDuration).toBeCloseTo(4.0, 2);
    expect(pattern.filenameRegex?.test('seg_0099.ts')).toBe(true);
    expect(pattern.filenameRegex?.test('ad_0001.ts')).toBe(false);
  });

  it('带 #EXT-X-CUE-OUT / #EXT-X-CUE-IN 的插入广告块在所有档位下均被剔除', () => {
    const playlist = [
      '#EXTM3U',
      ...makeBlock(12, 4.0, 'seg_'),
      '#EXT-X-DISCONTINUITY',
      '#EXT-X-CUE-OUT:12',
      ...makeBlock(3, 4.0, 'seg_'),
      '#EXT-X-CUE-IN',
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(8, 4.0, 'seg_'),
      '#EXT-X-ENDLIST',
    ].join('\n');

    for (const level of ['conservative', 'balanced', 'aggressive'] as const) {
      const result = stripAdBlocksByScoring(playlist, level);
      expect(result.removedBlocks).toBe(1);
      expect(result.removedSegments).toBe(3);
      expect(result.removedSeconds).toBeCloseTo(12, 1);
      expect(result.playlist).not.toContain('CUE-OUT');
    }
  });

  it('能识别非均匀重复时长签名广告（即便无 URL 关键词且同域同路径）', () => {
    const adSeq = ['#EXTINF:3.120,', 'https://cdn.example.com/main/hls/x1.ts', '#EXTINF:5.470,', 'https://cdn.example.com/main/hls/x2.ts', '#EXTINF:4.830,', 'https://cdn.example.com/main/hls/x3.ts'];
    const playlist = [
      '#EXTM3U',
      ...makeBlock(30, 6.0, 'ep_'),
      '#EXT-X-DISCONTINUITY',
      ...adSeq,
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(25, 6.0, 'ep_'),
      '#EXT-X-DISCONTINUITY',
      ...adSeq,
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(20, 6.0, 'ep_'),
      '#EXT-X-ENDLIST',
    ].join('\n');

    const blocks = parseAdBlocks(playlist.split('\n'));
    const dups = findDuplicateSignatureBlockIndices(blocks);
    expect(dups.size).toBe(2);

    const result = stripAdBlocksByScoring(playlist, 'balanced');
    expect(result.removedBlocks).toBe(2);
    expect(result.removedSegments).toBe(6);
    expect(result.playlist).not.toContain('x1.ts');
  });

  it('均衡模式下能剔除异目录 + 命名偏离的伪装中插广告，保守模式不动', () => {
    const playlist = [
      '#EXTM3U',
      ...makeBlock(30, 4.0, 'movie_', '/vod/2026/'),
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(4, 5.2, 'clip_', '/other/insert/'),
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(20, 4.0, 'movie_', '/vod/2026/'),
      '#EXT-X-ENDLIST',
    ].join('\n');

    const balanced = stripAdBlocksByScoring(playlist, 'balanced');
    expect(balanced.removedBlocks).toBe(1);
    expect(balanced.playlist).not.toContain('/other/insert/');
    expect(balanced.playlist).toContain('/vod/2026/movie_0000.ts');

    const conservative = stripAdBlocksByScoring(playlist, 'conservative');
    expect(conservative.removedBlocks).toBe(0);
  });

  it('能识别代理 URL 包装的广告分片（/api/proxy?url=...）并保留 EXT-X-KEY', () => {
    const proxy = (u: string) => `/api/proxy?url=${encodeURIComponent(u)}`;
    const playlist = [
      '#EXTM3U',
      '#EXTINF:4.0,',
      proxy('https://cdn.example.com/main/a0.ts'),
      '#EXTINF:4.0,',
      proxy('https://cdn.example.com/main/a1.ts'),
      '#EXTINF:4.0,',
      proxy('https://cdn.example.com/main/a2.ts'),
      '#EXTINF:4.0,',
      proxy('https://cdn.example.com/main/a3.ts'),
      '#EXT-X-DISCONTINUITY',
      '#EXT-X-KEY:METHOD=AES-128,URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fkey.bin"',
      '#EXTINF:5.0,',
      proxy('https://ads.other.com/preroll/p0.ts'),
      '#EXTINF:5.0,',
      proxy('https://ads.other.com/preroll/p1.ts'),
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:4.0,',
      proxy('https://cdn.example.com/main/a4.ts'),
      '#EXT-X-ENDLIST',
    ].join('\n');

    const result = stripAdBlocksByScoring(playlist, 'balanced');
    expect(result.removedBlocks).toBe(1);
    expect(result.playlist).not.toContain('preroll');
    expect(result.playlist).toContain('#EXT-X-KEY:METHOD=AES-128');
  });

  it('不会误杀直播清单（无 #EXT-X-ENDLIST）或周期性短块封装', () => {
    const live = [
      '#EXTM3U',
      ...makeBlock(10, 4.0, 'live_', '/live/'),
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(3, 5.0, 'other_', '/alt/'),
    ].join('\n');
    expect(stripAdBlocksByScoring(live, 'aggressive').removedBlocks).toBe(0);

    const chunked: string[] = ['#EXTM3U'];
    for (let g = 0; g < 8; g += 1) {
      if (g > 0) chunked.push('#EXT-X-DISCONTINUITY');
      chunked.push(...makeBlock(5, 4.0, `g${g}_`, `/vod/g${g}/`));
    }
    chunked.push('#EXT-X-ENDLIST');
    expect(stripAdBlocksByScoring(chunked.join('\n'), 'balanced').removedBlocks).toBe(0);
  });

  it('能识别时间网格异常（NTSC 30fps 插入到整数秒正片中）', () => {
    const ntscLines: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ntscLines.push('#EXTINF:3.333,', `https://cdn.example.com/main/hls/seg_${900 + i}.ts`);
    }
    const playlist = [
      '#EXTM3U',
      ...makeBlock(20, 4.0, 'seg_'),
      '#EXT-X-DISCONTINUITY',
      ...ntscLines,
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(15, 4.0, 'seg_'),
      '#EXT-X-ENDLIST',
    ].join('\n');

    const aggressive = stripAdBlocksByScoring(playlist, 'aggressive');
    expect(aggressive.removedBlocks).toBe(1);
    expect(aggressive.reasons).toContain('NTSC 帧率网格差异');
  });

  it('能剔除如意资源 5 片周期性封装中的 [4,4,4,4,3] 19s 伪装中插广告', () => {
    const lines: string[] = ['#EXTM3U'];
    for (let g = 0; g < 30; g += 1) {
      if (g > 0) lines.push('#EXT-X-DISCONTINUITY');
      if (g === 12) {
        for (const d of [4, 4, 4, 4, 3]) {
          lines.push(`#EXTINF:${d.toFixed(6)},`, `ad_ruyi_${d}.ts`);
        }
      } else {
        for (let s = 0; s < 5; s += 1) {
          lines.push(`#EXTINF:${(3.8 + ((g + s) % 5) * 0.13).toFixed(6)},`, `main_${g}_${s}.ts`);
        }
      }
    }
    lines.push('#EXT-X-ENDLIST');

    const res = analyzeAndStripAdGroups(lines.join('\n'), 'builtin_ruyi:93022:0', 'balanced');
    expect(res.removedSegments).toBe(5);
    expect(res.removedSeconds).toBeCloseTo(19, 1);
    expect(res.playlist).not.toContain('ad_ruyi_');
    expect(res.playlist).toContain('main_0_0.ts');
    expect(res.playlist).toContain('main_29_4.ts');
  });

  it('能剔除 iKun / 魔都 / 360 在 2026-12 实测的 17.6s 片头/中插/片尾广告目录与签名', () => {
    const ikunAd = [
      '#EXTINF:3.000,', '/20261119/VD50zTBF/10069kb/hls/a1.ts',
      '#EXTINF:3.000,', '/20261119/VD50zTBF/10069kb/hls/a2.ts',
      '#EXTINF:5.000,', '/20261119/VD50zTBF/10069kb/hls/a3.ts',
      '#EXTINF:3.000,', '/20261119/VD50zTBF/10069kb/hls/a4.ts',
      '#EXTINF:3.000,', '/20261119/VD50zTBF/10069kb/hls/a5.ts',
      '#EXTINF:0.640,', '/20261119/VD50zTBF/10069kb/hls/a6.ts',
    ];
    const playlist = [
      '#EXTM3U',
      ...ikunAd,
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(25, 3.12, 'ep_', '/20261211/E1rXDqsV/4261kb/hls/'),
      '#EXT-X-DISCONTINUITY',
      ...ikunAd,
      '#EXT-X-ENDLIST',
    ].join('\n');

    const res = analyzeAndStripAdGroups(playlist, 'builtin_ikun:1:0', 'balanced');
    expect(res.removedSegments).toBe(12);
    expect(res.playlist).not.toContain('VD50zTBF');
    expect(res.playlist).toContain('/20261211/E1rXDqsV/4261kb/hls/ep_0000.ts');

    // 单次出现的 360 时长签名 [5,5,5,2.567] 也能在均衡模式下拦截
    const single360 = [
      '#EXTM3U',
      ...makeBlock(30, 2.0, 'm_', '/20261218/wqNKGiuG/2018kb/hls/'),
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:5.000,', 'https://other.cdn/x1.ts',
      '#EXTINF:5.000,', 'https://other.cdn/x2.ts',
      '#EXTINF:5.000,', 'https://other.cdn/x3.ts',
      '#EXTINF:2.567,', 'https://other.cdn/x4.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const res360 = stripAdBlocksByScoring(single360, 'balanced');
    expect(res360.removedBlocks).toBe(1);
    expect(res360.removedSegments).toBe(4);
    expect(res360.playlist).not.toContain('other.cdn/x1.ts');
  });

  it('能剔除仅在片头与片尾出现 2 次的跨目录重复广告', () => {
    const ad = [
      '#EXTINF:4.000,', 'https://ad.example.com/spot/s1.ts',
      '#EXTINF:4.000,', 'https://ad.example.com/spot/s2.ts',
    ];
    const playlist = [
      '#EXTM3U',
      ...ad,
      '#EXT-X-DISCONTINUITY',
      ...makeBlock(20, 4.0, 'film_', '/main/'),
      '#EXT-X-DISCONTINUITY',
      ...ad,
      '#EXT-X-ENDLIST',
    ].join('\n');

    const res = analyzeAndStripAdGroups(playlist, undefined, 'conservative');
    expect(res.removedSegments).toBe(4);
    expect(res.playlist).not.toContain('ad.example.com');
  });
});
