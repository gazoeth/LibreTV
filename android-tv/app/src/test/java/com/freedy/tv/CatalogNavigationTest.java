package com.freedy.tv;

import android.os.Handler;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.LooperMode;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.List;
import static org.junit.Assert.*;

/** 使用离线目录验证分类归属与电视操作，不代表来源在线或盒子真机可播。 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, qualifiers = "w960dp-h540dp-land-xhdpi")
@LooperMode(LooperMode.Mode.PAUSED)
public class CatalogNavigationTest {
    @Test public void categoryTreeKeepsSourceIdsAndNestedChildren() throws Exception {
        JSONArray rows = new JSONArray();
        rows.put(category("90", "电视剧", "0")); rows.put(category("310", "欧美剧", "90"));
        rows.put(category("311", "英剧", "310")); rows.put(category("100", "电影", "0"));
        rows.put(category("320", "伦理", "90"));
        List<TvCatalog.Category> result = TvCatalog.categories(rows, "tv");
        assertEquals(3, result.size()); assertEquals("90", result.get(0).id);
        assertEquals("311", result.get(2).id);
    }
    @Test public void absentRootsUseNamedLeavesWithoutInventingOtherTypes() throws Exception {
        JSONArray rows = new JSONArray(); rows.put(category("70", "科幻片", "")); rows.put(category("80", "日本动漫", ""));
        assertEquals("70", TvCatalog.categories(rows, "movie").get(0).id);
        assertEquals("80", TvCatalog.categories(rows, "anime").get(0).id);
        assertTrue(TvCatalog.categories(rows, "sports").isEmpty());
    }
    @Test public void libraryExposesAllSevenTypesAndSeparateFilters() throws Exception {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).create().visible();
        try {
            MainActivity app = controller.get(); stopStartup(app);
            field("section").setInt(app, 1); method("updateNav").invoke(app); method("updateTabs").invoke(app);
            View root = app.findViewById(android.R.id.content);
            for (String label : TvCatalog.LABELS) {
                TextView tab = text(root, label); assertNotNull(label, tab); assertTrue(tab.isFocusable()); assertTrue(tab.isClickable());
            }
            assertNotNull(text(root, "子分类 ▾")); assertNotNull(text(root, "自动 ▾"));
        } finally { controller.destroy(); }
    }
    @Test public void catalogPagingRemainsAvailableBelowPosterGrid() throws Exception {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).create().visible();
        try {
            MainActivity app = controller.get(); stopStartup(app);
            field("section").setInt(app, 1);
            TvCatalog.Page page = new TvCatalog.Page(); page.sourceName = "离线来源"; page.pageCount = 3; page.number = 2;
            field("catalogPage").setInt(app, 2); field("catalog").set(app, page);
            method("updateTabs").invoke(app);
            TvContent item = new TvContent(); item.id = "fixture"; item.title = "离线影片"; item.sourceKey = "test";
            Method render = MainActivity.class.getDeclaredMethod("render", List.class, boolean.class); render.setAccessible(true);
            render.invoke(app, Arrays.asList(item), true);
            View root = app.findViewById(android.R.id.content);
            root.measure(View.MeasureSpec.makeMeasureSpec(1920, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY));
            root.layout(0, 0, 1920, 1080);
            TextView previous = text(root, "上一页"), next = text(root, "下一页");
            assertNotNull(previous); assertNotNull(next); assertTrue(previous.isFocusable()); assertTrue(next.isFocusable());
            assertNotNull(text(root, "2 / 3"));
            assertTrue(next.getHeight() > 0); assertTrue(next.getBottom() <= 1080);
        } finally { controller.destroy(); }
    }
    private static void stopStartup(MainActivity app) throws Exception {
        ((Handler) field("main").get(app)).removeCallbacksAndMessages(null);
    }
    private static Field field(String name) throws Exception { Field f = MainActivity.class.getDeclaredField(name); f.setAccessible(true); return f; }
    private static Method method(String name) throws Exception { Method m = MainActivity.class.getDeclaredMethod(name); m.setAccessible(true); return m; }
    private static JSONObject category(String id, String name, String parent) throws Exception { return new JSONObject().put("type_id", id).put("type_name", name).put("type_pid", parent); }
    private static TextView text(View view, String label) {
        if (view instanceof TextView && label.contentEquals(((TextView) view).getText())) return (TextView) view;
        if (view instanceof ViewGroup) for (int i = 0; i < ((ViewGroup) view).getChildCount(); i++) { TextView result = text(((ViewGroup) view).getChildAt(i), label); if (result != null) return result; }
        return null;
    }
}
