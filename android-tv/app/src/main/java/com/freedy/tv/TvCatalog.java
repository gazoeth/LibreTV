package com.freedy.tv;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** 分类名称与父子关系只在目录边界解析，不把资源站编号写入界面。 */
final class TvCatalog {
    static final String[] TYPES = {"movie", "tv", "short", "variety", "anime", "documentary", "sports"};
    static final String[] LABELS = {"电影", "电视剧", "短剧", "综艺", "动漫", "纪录片", "体育"};
    static final class Category {
        final String id, name, parent;
        Category(String id, String name, String parent) { this.id = id; this.name = name; this.parent = parent; }
    }
    static final class Page {
        String sourceKey = "", sourceName = "", category = "", categoryName = "", notice = "";
        int number = 1, pageCount = 1;
        final List<Category> categories = new ArrayList<>();
        final List<TvContent> items = new ArrayList<>();
    }
    static boolean blocked(String value) { return value.matches(".*(伦理|三级|两性|写真|擦边).*" ); }
    static boolean rootMatches(String type, String name) {
        switch (type) {
            case "movie": return name.matches("电影片?|4[Kk]电影|Netflix电影");
            case "tv": return name.matches("连续剧|电视剧");
            case "short": return name.matches(".*(短剧|爽剧).*" );
            case "variety": return name.matches("综艺片?");
            case "anime": return name.matches("动漫片?|动画片?");
            case "documentary": return name.matches(".*(纪录|记录).*" );
            case "sports": return name.contains("体育");
            default: return false;
        }
    }
    static List<Category> categories(JSONArray rows, String type) throws Exception {
        List<Category> all = new ArrayList<>();
        if (rows != null) for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i); if (row == null) continue;
            String id = row.optString("type_id"), name = row.optString("type_name");
            if (id.matches("[0-9]{1,10}") && !name.isEmpty() && !blocked(name)) all.add(new Category(id, name, row.optString("type_pid")));
        }
        Set<String> selected = new LinkedHashSet<>();
        for (Category c : all) if (rootMatches(type, c.name)) selected.add(c.id);
        // 多级分类由父关系递增闭包选出，来源没有类型根节点时才匹配常见叶子名称。
        boolean changed;
        do { changed = false; for (Category c : all) if (selected.contains(c.parent) && selected.add(c.id)) changed = true; } while (changed);
        if (selected.isEmpty()) for (Category c : all) {
            boolean match = "tv".equals(type) ? c.name.matches("国产剧|大陆剧|香港剧|台湾剧|港台剧|欧美剧|韩剧|韩国剧|日剧|日本剧|海外剧|泰国剧|泰剧|日韩剧")
                : "movie".equals(type) ? c.name.matches("动作片|喜剧片|爱情片|科幻片|恐怖片|剧情片|战争片|悬疑片|惊悚片|动画电影")
                : "anime".equals(type) ? c.name.matches(".*(动漫|动画).*" )
                : "variety".equals(type) && c.name.contains("综艺");
            if (match) selected.add(c.id);
        }
        List<Category> result = new ArrayList<>();
        for (Category c : all) if (selected.contains(c.id)) result.add(c);
        return result;
    }
    private TvCatalog() { }
}
