import type { SourceConfig } from './types';

/**
 * 内置点播源清单（2026-12 整合更新）：
 * - 完整保留原 22 个内置源的 key 与已核验参数（兼容历史记录、收藏、ZIP0_LINE_KEYS 与首页专题）。
 * - 合并 https://raw.githubusercontent.com/rapier15sapper/ew/refs/heads/main/test.json
 *   全量 78 条源中的独立域名/接口（剔除纯 HTTP/HTTPS 重复镜像，优先保留 HTTPS）。
 * - 常规源（normal）：52 个（18 个已核验主力源默认启用，其余默认关闭避免首屏并发拖慢，可在「设置 → 源管理 → 点播源」按需启用或批量测活）。
 * - 成人/18+ 源（premium）：22 个（全部标记 `isAdult: true, enabledByDefault: false`，默认受成人内容过滤保护，不进入首页推荐与全片库）。
 */
export const BUILTIN_VOD_SOURCES: SourceConfig[] = [
  // —— 已核验主力常规源（默认启用，保留原有 key） ——
  { key: 'builtin_dyttzy', name: '电影天堂资源', url: 'https://caiji.dyttzyapi.com/api.php/provide/vod' },
  { key: 'builtin_mdzy', name: '魔都资源', url: 'https://www.mdzyapi.com/api.php/provide/vod' },
  { key: 'builtin_ikun', name: 'iKun资源', url: 'https://ikunzyapi.com/api.php/provide/vod' },
  { key: 'builtin_bfzy', name: '暴风资源', url: 'https://bfzyapi.com/api.php/provide/vod' },
  { key: 'builtin_jisu', name: '极速资源', url: 'https://jszyapi.com/api.php/provide/vod' },
  { key: 'builtin_uku', name: 'U酷资源', url: 'https://api.ukuapi.com/api.php/provide/vod' },
  { key: 'builtin_360zy', name: '360资源', url: 'https://360zy.com/api.php/provide/vod' },
  { key: 'builtin_xinlang', name: '新浪点播', url: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod' },
  { key: 'builtin_zuid', name: '最大资源', url: 'https://api.zuidapi.com/api.php/provide/vod' },
  { key: 'builtin_ruyi', name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod' },
  { key: 'builtin_jinying', name: '金鹰资源', url: 'https://jyzyapi.com/api.php/provide/vod' },
  { key: 'builtin_hongniu2', name: '红牛资源', url: 'https://www.hongniuzy2.com/api.php/provide/vod/from/hnm3u8/at/josn' },
  { key: 'builtin_ffzy', name: '非凡影视', url: 'https://api.ffzyapi.com/api.php/provide/vod' },
  { key: 'builtin_hongniu3', name: '红牛资源（二）', url: 'https://www.hongniuzy3.com/api.php/provide/vod/from/hnm3u8/at/josn' },
  { key: 'builtin_subo', name: '速播资源', url: 'https://subocaiji.com/api.php/provide/vod' },
  { key: 'builtin_feifan', name: '非凡资源2', url: 'https://cj.ffzyapi.com/api.php/provide/vod' },
  { key: 'builtin_bdzy', name: '百度云资源', url: 'https://api.apibdzy.com/api.php/provide/vod' },
  { key: 'builtin_lzi', name: '量子资源', url: 'https://cj.lziapi.com/api.php/provide/vod/from/lzm3u8' },

  // —— 原有保留备用源（默认关闭） ——
  { key: 'builtin_uku2', name: 'U酷资源2', url: 'https://api.ukuapi88.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_wolong', name: '卧龙资源', url: 'https://wolongzyw.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_wangwang', name: '旺旺资源', url: 'https://api.wwzy.tv/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_maotai', name: '茅台资源', url: 'https://caiji.maotaizy.cc/api.php/provide/vod', enabledByDefault: false },

  // —— 2026-12 新增常规点播源（源自 ew/test.json，默认关闭，支持测活与按需启用） ——
  { key: 'builtin_ew_feifan', name: '非凡资源 (线路5)', url: 'http://ffzy5.tv/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_feifan1', name: '非凡线路1', url: 'http://ffzy1.tv/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wolong2', name: '卧龙采集', url: 'https://collect.wolongzyw.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wolongcc', name: '卧龙CC', url: 'https://collect.wolongzy.cc/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_baofeng2', name: '暴风APP', url: 'https://app.bfzyapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_tianya', name: '天涯资源', url: 'https://tyyszy.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_tianyazy', name: '天涯海角', url: 'https://tyyszyapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wujin', name: '无尽资源', url: 'https://api.wujinapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wujin2', name: '无尽ME', url: 'https://api.wujinapi.me/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wujincc', name: '无尽CC', url: 'https://api.wujinapi.cc/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wujinnet', name: '无尽NET', url: 'https://api.wujinapi.net/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_wangwang_site', name: '旺旺资源站', url: 'https://wwzy.tv/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_guangsu', name: '光速资源', url: 'https://api.guangsuapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_huya', name: '虎牙资源', url: 'https://www.huyaapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_haihua', name: '海豚资源', url: 'https://hhzyapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_aidan', name: '爱蛋资源', url: 'https://lovedan.net/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_moduzy', name: '魔都影视', url: 'https://www.moduzy.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_modudongman', name: '魔都动漫', url: 'https://caiji.moduapi.cc/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_yilingba2', name: '1080JSON', url: 'https://api.1080zyku.com/inc/apijson.php', enabledByDefault: false },
  { key: 'builtin_ew_yaya', name: '丫丫点播', url: 'https://cj.yayazy.net/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_zuidame', name: '最大点播', url: 'http://zuidazy.me/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_yinghua', name: '樱花资源', url: 'https://m3u8.apiyhzy.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_bubugao', name: '步步高资源', url: 'https://api.yparse.com/api/json', enabledByDefault: false },
  { key: 'builtin_ew_niuniu', name: '牛牛点播', url: 'https://api.niuniuzy.me/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_suoni', name: '索尼资源', url: 'https://suoniapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_suonisd', name: '索尼-闪电', url: 'https://xsd.sdzyapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_dbzy', name: '豆瓣资源', url: 'https://dbzy.tv/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_jinying2', name: '金鹰点播', url: 'https://jinyingzy.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_shandian', name: '闪电资源', url: 'https://sdzyapi.com/api.php/provide/vod', enabledByDefault: false },
  { key: 'builtin_ew_piaoling', name: '飘零资源', url: 'https://p2100.net/api.php/provide/vod', enabledByDefault: false },

  // —— 2026-12 新增成人/18+ 点播源（源自 ew/test.json premium 分组，受成人过滤保护） ——
  { key: 'builtin_adult_leba', name: '乐播资源', url: 'https://lbapi9.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_ck', name: 'CK资源', url: 'https://www.ckzy1.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_jkun', name: 'JKun资源', url: 'https://jkunzyapi.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_155', name: '155资源', url: 'https://155api.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_lsb', name: 'LSB资源', url: 'https://apilsbzy1.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_hsck', name: '黄色仓库', url: 'https://hsckzy.vip/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_yutu', name: '玉兔资源', url: 'https://yutuzy10.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_msnii', name: '美少女资源站', url: 'https://www.msnii.com/api/json.php', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_xrbsp', name: '淫水机资源站', url: 'https://www.xrbsp.com/api/json.php', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_gdlsp', name: '香奶儿资源站', url: 'https://www.gdlsp.com/api/json.php', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_kxgav', name: '白嫖资源站', url: 'https://www.kxgav.com/api/json.php', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_pgxdy', name: '黄AV资源站', url: 'https://www.pgxdy.com/api/json.php', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_baiwan', name: '百万资源', url: 'https://api.bwzyz.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_madou', name: '91麻豆', url: 'https://91md.me/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_aosika', name: '奥斯卡资源', url: 'https://aosikazy.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_naixiang', name: '奶香香', url: 'https://naixxzy.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_senlin', name: '森林资源', url: 'https://slapibf.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_fanhao', name: '番号资源', url: 'http://fhapi9.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_jingpin', name: '精品资源', url: 'https://www.jingpinx.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_shayu', name: '鲨鱼资源', url: 'https://shayuapi.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_xiaoji', name: '小鸡资源', url: 'https://api.xiaojizy.live/provide/vod', isAdult: true, enabledByDefault: false },
  { key: 'builtin_adult_xibao', name: '细胞采集', url: 'https://www.xxibaozyw.com/api.php/provide/vod', isAdult: true, enabledByDefault: false },
];

/** ZIP0 公开分类页返回的线路标识；复用已有来源，避免重复接入。 */
export const ZIP0_LINE_KEYS = [
  'builtin_dyttzy', 'builtin_ruyi', 'builtin_bfzy', 'builtin_ffzy', 'builtin_360zy',
  'builtin_jisu', 'builtin_mdzy', 'builtin_zuid', 'builtin_ikun', 'builtin_lzi',
] as const;
