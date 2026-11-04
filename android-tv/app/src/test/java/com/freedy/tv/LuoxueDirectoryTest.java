package com.freedy.tv;

import android.app.Application;
import android.content.Intent;
import android.os.Handler;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.LooperMode;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import static org.junit.Assert.*;

/** 公开 M3U 的离线语义与原生线路操作；不把 HTTP 可连接当作解码成功。 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28)
@LooperMode(LooperMode.Mode.PAUSED)
public class LuoxueDirectoryTest {
    @Test public void parserHandlesRelativeUrlsAndQuotedCommaWhileSkippingMulticast() throws Exception {
        String list = "#EXTM3U\n#EXTINF:-1 group-title=\"地方,频道\" tvg-logo=\"https://example.invalid/logo.png\",测试台\nstream.m3u8\n"
            + "#EXTINF:-1 group-title=\"央视\",CCTV1\nrtp://239.1.2.3:8008\n";
        List<TvContent> rows = LuoxueDirectory.parse(list, "https://example.invalid/live/list.m3u", "test", "测试来源");
        assertEquals(1, rows.size()); assertEquals("地方,频道", rows.get(0).subtitle);
        assertEquals("https://example.invalid/live/stream.m3u8", rows.get(0).streamUrl);
        assertEquals(1, rows.get(0).liveRoutes.size());
    }
    @Test public void matchingChannelsKeepDistinctBackupUrlsAndDeduplicateExactUrls() throws Exception {
        Map<String, TvContent> merged = new LinkedHashMap<>();
        LuoxueDirectory.merge(merged, LuoxueDirectory.parse("#EXTINF:-1 group-title=\"央视\",CCTV-1 综合\nhttps://example.invalid/a.m3u8", "https://example.invalid/", "a", "来源甲"));
        List<TvContent> second = LuoxueDirectory.parse("#EXTINF:-1 group-title=\"综合\",CCTV1高清\nhttps://example.invalid/b.m3u8", "https://example.invalid/", "b", "来源乙");
        LuoxueDirectory.merge(merged, second); LuoxueDirectory.merge(merged, second);
        assertEquals(1, merged.size()); TvContent item = LuoxueDirectory.snapshot(merged).get(0); assertEquals(2, item.liveRoutes.size());
        String identity = item.key(); item.streamUrl = item.liveRoutes.get(1).url; assertEquals(identity, item.key());
        TvContent restored = TvContent.fromJson(item.toJson()); assertEquals(identity, restored.key()); assertEquals(2, restored.liveRoutes.size());
        assertEquals("来源乙", restored.liveRoutes.get(1).name);
    }
    @Test public void differentRegionalNamesAreNotMergedAndRadioIsNotAddedToTelevision() throws Exception {
        String list = "#EXTINF:-1 group-title=\"央视\",CCTV4美洲\nhttps://example.invalid/us.m3u8\n"
            + "#EXTINF:-1 group-title=\"央视\",CCTV4欧洲\nhttps://example.invalid/eu.m3u8\n"
            + "#EXTINF:-1 group-title=\"FM广播\",某电台\nhttps://example.invalid/radio.mp3\n";
        assertEquals(2, LuoxueDirectory.parse(list, "https://example.invalid/", "test", "测试来源").size());
    }
    @Test public void liveSourcePanelSwitchesUrlWithoutLosingChannelIdentity() throws Exception {
        Application context = RuntimeEnvironment.getApplication();
        TvContent item = new TvContent(); item.live = true; item.id = "cctv1"; item.channelKey = "luoxue:cctv1";
        item.title = "CCTV1"; item.sourceKey = "luoxue"; item.sourceName = "来源甲"; item.streamUrl = "https://example.invalid/a.m3u8";
        item.liveRoutes.add(new TvContent.LiveRoute(item.streamUrl, "来源甲")); item.liveRoutes.add(new TvContent.LiveRoute("https://example.invalid/b.m3u8", "来源乙"));
        ActivityController<PlayerActivity> controller = Robolectric.buildActivity(PlayerActivity.class, new Intent(context, PlayerActivity.class).putExtra("freedy.content", item.toJson().toString())).create().visible();
        try {
            PlayerActivity app = controller.get(); Method show = PlayerActivity.class.getDeclaredMethod("showItems", boolean.class); show.setAccessible(true); show.invoke(app, true);
            TextView button = text(app.findViewById(android.R.id.content), "线路 2 · 来源乙"); assertNotNull(button); assertTrue(button.performClick());
            Field content = PlayerActivity.class.getDeclaredField("content"); content.setAccessible(true); TvContent selected = (TvContent) content.get(app);
            assertEquals("https://example.invalid/b.m3u8", selected.streamUrl); assertEquals(item.key(), selected.key());
        } finally { controller.destroy(); }
    }
    @Test public void largeDirectoryOnlyCreatesFortyCardsAndSupportsNextPage() throws Exception {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).create().visible();
        try {
            MainActivity app = controller.get(); ((Handler) field("main").get(app)).removeCallbacksAndMessages(null); ((TvRepository) field("repository").get(app)).close();
            field("section").setInt(app, 2); List<TvContent> items = new ArrayList<>();
            for (int i = 0; i < 95; i++) { TvContent item = new TvContent(); item.id = "channel-" + i; item.title = "频道" + i; item.live = true; item.sourceKey = "test"; items.add(item); }
            field("directoryItems").set(app, items); Method tabs = MainActivity.class.getDeclaredMethod("updateTabs"); tabs.setAccessible(true); tabs.invoke(app);
            Method render = MainActivity.class.getDeclaredMethod("renderDirectory", boolean.class); render.setAccessible(true); render.invoke(app, true);
            assertEquals(40, ((List<?>) field("visible").get(app)).size()); assertNotNull(text(app.findViewById(android.R.id.content), "1 / 3"));
            assertTrue(text(app.findViewById(android.R.id.content), "下一页").performClick()); assertEquals(2, field("directoryPage").getInt(app));
            assertEquals(40, ((List<?>) field("visible").get(app)).size());
        } finally { controller.destroy(); }
    }
    private static Field field(String name) throws Exception { Field f = MainActivity.class.getDeclaredField(name); f.setAccessible(true); return f; }
    private static TextView text(View view, String label) {
        if (view instanceof TextView && label.contentEquals(((TextView) view).getText())) return (TextView) view;
        if (view instanceof ViewGroup) for (int i = 0; i < ((ViewGroup) view).getChildCount(); i++) { TextView found = text(((ViewGroup) view).getChildAt(i), label); if (found != null) return found; }
        return null;
    }
}
