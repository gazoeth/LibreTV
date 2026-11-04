package com.freedy.tv;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Handler;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import org.robolectric.annotation.LooperMode;
import java.io.File;
import java.io.FileOutputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import static org.junit.Assert.*;

/** 使用离线占位海报渲染真实 View 布局，截图仅供版式检查，不代表真机或在线内容。 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, qualifiers = "w960dp-h540dp-land-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@LooperMode(LooperMode.Mode.PAUSED)
public class TvLayoutPreviewTest {
    @Test public void renderHomeAt1080p() throws Exception {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).create().visible();
        try {
            MainActivity app = controller.get(); stop(app);
            FrameLayout stage = (FrameLayout) field("stage").get(app); stage.removeAllViews();
            ScrollView scroll = new ScrollView(app); LinearLayout rows = new LinearLayout(app); rows.setOrientation(LinearLayout.VERTICAL); scroll.addView(rows); stage.addView(scroll);
            String[] labels = {"欧美剧", "欧美电影", "日韩剧"};
            for (int i = 0; i < labels.length; i++) {
                Method rowMethod = MainActivity.class.getDeclaredMethod("homeRow", LinearLayout.class, String.class, int.class); rowMethod.setAccessible(true);
                LinearLayout row = (LinearLayout) rowMethod.invoke(app, rows, labels[i], i);
                Method fill = MainActivity.class.getDeclaredMethod("fillHomeRow", LinearLayout.class, List.class, int.class); fill.setAccessible(true); fill.invoke(app, row, fixture(), field("requestId").getInt(app)); assertEquals(10, row.getChildCount());
            }
            snapshot(app, "home-1080.png");
        } finally { controller.destroy(); }
    }
    @Test public void renderLibraryAt1080p() throws Exception {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).create().visible();
        try {
            MainActivity app = controller.get(); stop(app); field("section").setInt(app, 1); field("filmType").setInt(app, 1);
            ((android.widget.TextView) field("heading").get(app)).setText("电视剧");
            Method nav = MainActivity.class.getDeclaredMethod("updateNav"); nav.setAccessible(true); nav.invoke(app);
            TvCatalog.Page page = new TvCatalog.Page(); page.sourceName = "离线来源"; page.categoryName = "欧美剧"; page.pageCount = 18; page.items.addAll(fixture());
            field("catalog").set(app, page); field("catalogSourceName").set(app, "离线来源");
            Method tabs = MainActivity.class.getDeclaredMethod("updateTabs"); tabs.setAccessible(true); tabs.invoke(app);
            Method render = MainActivity.class.getDeclaredMethod("render", List.class, boolean.class); render.setAccessible(true); render.invoke(app, page.items, true);
            snapshot(app, "library-1080.png");
        } finally { controller.destroy(); }
    }
    private static List<TvContent> fixture() {
        String[] names = {"星际航行", "海岸之城", "迷雾之中", "远方来信", "深夜故事", "回到未来", "山海之间", "光影之旅", "午夜电台", "无尽夏日"};
        List<TvContent> list = new ArrayList<>(); for (int i = 0; i < names.length; i++) { TvContent item = new TvContent(); item.id = "preview-" + i; item.title = names[i]; item.sourceKey = "offline-preview"; list.add(item); } return list;
    }
    private static void stop(MainActivity app) throws Exception { ((Handler) field("main").get(app)).removeCallbacksAndMessages(null); ((TvRepository) field("repository").get(app)).close(); }
    private static Field field(String name) throws Exception { Field f = MainActivity.class.getDeclaredField(name); f.setAccessible(true); return f; }
    private static void snapshot(MainActivity app, String name) throws Exception {
        View root = app.findViewById(android.R.id.content);
        root.measure(View.MeasureSpec.makeMeasureSpec(1920, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY)); root.layout(0, 0, 1920, 1080);
        assertTrue(root.getHeight() == 1080 && root.getWidth() == 1920);
        Bitmap bitmap = Bitmap.createBitmap(1920, 1080, Bitmap.Config.ARGB_8888); root.draw(new Canvas(bitmap));
        File directory = new File(System.getProperty("java.io.tmpdir"), "freedy-layout-previews"); assertTrue(directory.isDirectory() || directory.mkdirs());
        try (FileOutputStream out = new FileOutputStream(new File(directory, name))) { assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)); }
        bitmap.recycle();
    }
}
