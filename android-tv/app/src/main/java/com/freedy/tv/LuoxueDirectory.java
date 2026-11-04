package com.freedy.tv;

import java.net.URI;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 读取公开 M3U 清单；不执行第三方脚本，不使用浏览器 Cookie 或私有捕获接口。 */
final class LuoxueDirectory {
    static final class Result {
        final List<TvContent> items;
        final int settled, total, failed;
        Result(List<TvContent> items, int settled, int total, int failed) { this.items = items; this.settled = settled; this.total = total; this.failed = failed; }
    }
    static List<TvContent> parse(String playlist, String base, String sourceId, String sourceName) throws Exception {
        List<TvContent> rows = new ArrayList<>(); String info = "";
        URI origin = new URI(base);
        for (String raw : playlist.replace("\uFEFF", "").split("\\r?\\n")) {
            if (Thread.currentThread().isInterrupted()) throw new Exception("请求已取消");
            String line = raw.trim(); if (line.isEmpty()) continue;
            if (line.startsWith("#EXTINF:")) { info = line; continue; }
            if (line.startsWith("#")) continue;
            String metadata = info; info = ""; if (metadata.isEmpty()) continue;
            int comma = commaOutsideQuotes(metadata); if (comma < 0) continue;
            String name = metadata.substring(comma + 1).trim(); if (name.isEmpty()) continue;
            String group = attribute(metadata, "group-title");
            if ((group + " " + sourceName).matches("(?i).*(广播|收音|radio|\\bfm\\b).*")) continue;
            try {
                URI url = origin.resolve(line);
                if (!"https".equalsIgnoreCase(url.getScheme()) && !"http".equalsIgnoreCase(url.getScheme())) continue;
                if (url.getHost() == null || url.getUserInfo() != null) continue;
                String identity = Normalizer.normalize(name, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT)
                    .replaceAll("\\s+", "").replaceAll("(?i)(高清|超清|标清|HD|SD|4K|1080P|720P)$", "");
                boolean relay = attribute(metadata, "tvg-name").matches("(?i).*RTHK\\s*33.*");
                Matcher cctv = Pattern.compile("^(?:cctv|央视|中央)[-_]?(\\d{1,2})(\\+|plus)?(?:套)?(?:综合|财经|综艺|中文国际|体育|电影|军事|国防军事|电视剧|纪录|记录|科教|戏曲|社会与法|新闻|少儿|音乐|奥林匹克|农业农村)?$", Pattern.CASE_INSENSITIVE).matcher(identity);
                if (!relay && cctv.matches()) { identity = "cctv" + Integer.parseInt(cctv.group(1)) + (cctv.group(2) == null ? "" : "+"); group = "央视"; }
                if (relay) { identity = "rthk33-cctv1-relay"; group = "香港"; name = "RTHK33（CCTV1转播）"; }
                if (group.isEmpty()) group = "其他";
                TvContent item = new TvContent(); item.live = true; item.id = group + ":" + identity;
                item.channelKey = "luoxue:" + item.id; item.title = name; item.subtitle = group;
                item.sourceKey = "luoxue"; item.sourceName = sourceName; item.streamUrl = url.toString();
                item.poster = attribute(metadata, "tvg-logo");
                item.liveRoutes.add(new TvContent.LiveRoute(item.streamUrl, sourceName)); rows.add(item);
                if (rows.size() >= 20000) throw new Exception("订阅频道超过设备目录上限，请选择单个来源");
            } catch (java.net.URISyntaxException | IllegalArgumentException ignored) { }
        }
        return rows;
    }
    private static int commaOutsideQuotes(String value) {
        char quote = 0;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (quote != 0) { if (c == quote) quote = 0; }
            else if (c == '\"' || c == '\'') quote = c;
            else if (c == ',') return i;
        }
        return -1;
    }
    private static String attribute(String text, String key) {
        Matcher m = Pattern.compile(Pattern.quote(key) + "\\s*=\\s*([\"'])(.*?)\\1", Pattern.CASE_INSENSITIVE).matcher(text);
        return m.find() ? m.group(2) : "";
    }
    static void merge(Map<String, TvContent> grouped, List<TvContent> rows) throws Exception {
        for (TvContent item : rows) {
            TvContent first = grouped.get(item.channelKey);
            if (first == null) { if (grouped.size() >= 20000) throw new Exception("频道过多，请选择单个订阅"); grouped.put(item.channelKey, item); }
            else if (first.liveRoutes.size() < 8) {
                boolean exists = false; for (TvContent.LiveRoute route : first.liveRoutes) if (route.url.equals(item.streamUrl)) exists = true;
                if (!exists) first.liveRoutes.add(new TvContent.LiveRoute(item.streamUrl, item.sourceName));
            }
        }
    }
    static List<TvContent> snapshot(Map<String, TvContent> grouped) {
        List<TvContent> items = new ArrayList<>();
        for (TvContent item : grouped.values()) {
            TvContent copy = TvContent.fromJson(item.toJson());
            java.util.Collections.sort(copy.liveRoutes, (a, b) -> Integer.compare(routeRank(a.url), routeRank(b.url)));
            if (!copy.liveRoutes.isEmpty()) { copy.streamUrl = copy.liveRoutes.get(0).url; copy.sourceName = copy.liveRoutes.get(0).name; }
            items.add(copy);
        }
        java.util.Collections.sort(items, (a, b) -> (a.subtitle + a.title).compareTo(b.subtitle + b.title));
        return items;
    }
    private static int routeRank(String value) {
        try { String host = new URI(value).getHost(); return (host != null && host.contains(":") ? 2 : 0) + (value.startsWith("https:") ? 0 : 1); }
        catch (Exception ignored) { return 4; }
    }
    private LuoxueDirectory() { }
}
