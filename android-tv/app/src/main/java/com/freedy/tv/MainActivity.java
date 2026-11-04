package com.freedy.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.TextUtils;
import android.util.LruCache;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 独立于网页引擎的电视首页，所有内容操作均可通过方向键及确认键完成。 */
public final class MainActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService images = Executors.newFixedThreadPool(3);
    private final java.util.Map<String, List<java.lang.ref.WeakReference<ImageView>>> imageWaiters = new java.util.HashMap<>();
    private final LruCache<String, Bitmap> imageCache = new LruCache<String, Bitmap>(12 * 1024 * 1024) {
        @Override protected int sizeOf(String key, Bitmap value) { return value.getByteCount(); }
    };
    private static final String[] NAV = {"首页", "影视", "电视", "广播", "收藏", "最近观看", "搜索", "设置"};
    private static final String[] KINDS = {"western-tv", "western-movie", "jpkr-tv", "cn-anime", "jpkr-variety"};
    private static final String[] LABELS = {"欧美剧", "欧美电影", "日韩剧", "大陆动漫", "日韩综艺"};
    private final List<TextView> navViews = new ArrayList<>();
    private final List<View> tabViews = new ArrayList<>();
    private TvRepository repository;
    private TvStore store;
    private LinearLayout content;
    private LinearLayout tabs;
    private FrameLayout stage;
    private TextView heading;
    private int section = 0;
    private int filmType = 0, catalogPage = 1;
    private String catalogSource = "", catalogSourceName = "自动", catalogCategory = "";
    private TvCatalog.Page catalog;
    private boolean sourcePinned;
    private String directoryGroup = "全部";
    private String tvProvider = "luoxue", tvProviderName = "洛雪聚合";
    private int directoryPage = 1, directoryPageCount = 1;
    private TextView directoryCounter;
    private String directoryStatus = "";
    private List<TvContent> directoryItems = new ArrayList<>();
    private LinearLayout filterBar, pager;
    private TextView counter;
    private int requestId = 0;
    private boolean destroyed;
    private String query = "";
    private String tvRegion = "CN", tvRegionName = "中国";
    private String radioRegion = "CN", radioRegionName = "中国";
    private AlertDialog regionDialog;
    private View firstCard;
    private ScrollView currentScroll;
    private List<TvContent> visible = new ArrayList<>();

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        getWindow().setNavigationBarColor(TvStyle.BG);
        repository = new TvRepository(this);
        store = new TvStore(this);
        SharedPreferences prefs = getSharedPreferences("freedy_native", MODE_PRIVATE);
        tvRegion = prefs.getString("tv_region", "CN"); tvRegionName = prefs.getString("tv_region_name", "中国");
        radioRegion = prefs.getString("radio_region", "CN"); radioRegionName = prefs.getString("radio_region_name", "中国");
        tvProvider = prefs.getString("tv_provider", "luoxue"); tvProviderName = prefs.getString("tv_provider_name", "洛雪聚合");
        buildLayout();
        // 先完成原生页面创建，再调度目录读取，网络不参与启动界面构建。
        navViews.get(section).requestFocus();
        main.post(() -> { if (!destroyed) load(true); });
    }

    private int dp(float n) { return TvStyle.dp(this, n); }

    private void buildLayout() {
        LinearLayout shell = new LinearLayout(this);
        shell.setOrientation(LinearLayout.HORIZONTAL);
        shell.setBackgroundColor(TvStyle.BG);
        shell.setPadding(dp(24), dp(22), dp(24), dp(18));
        LinearLayout rail = new LinearLayout(this);
        rail.setOrientation(LinearLayout.VERTICAL);
        rail.setPadding(0, 0, dp(14), 0);
        shell.addView(rail, new LinearLayout.LayoutParams(dp(112), -1));
        TextView brand = TvStyle.text(this, "FreeDY", 26, TvStyle.GREEN);
        brand.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        brand.setPadding(dp(10), dp(2), 0, dp(24));
        rail.addView(brand);
        for (int i = 0; i < NAV.length; i++) {
            final int target = i;
            TextView button = TvStyle.text(this, NAV[i], 16, TvStyle.TEXT);
            button.setId(View.generateViewId());
            button.setGravity(Gravity.CENTER_VERTICAL);
            button.setPadding(dp(15), 0, dp(8), 0);
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, dp(38));
            p.bottomMargin = dp(6);
            rail.addView(button, p);
            button.setOnClickListener(v -> selectSection(target));
            navViews.add(button);
        }
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(10), 0, dp(2), 0);
        shell.addView(content, new LinearLayout.LayoutParams(0, -1, 1));
        heading = TvStyle.text(this, "精选推荐", 23, TvStyle.TEXT);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        heading.setPadding(0, dp(3), 0, dp(14));
        content.addView(heading, new LinearLayout.LayoutParams(-1, dp(48)));
        tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        HorizontalScrollView tabScroll = new HorizontalScrollView(this);
        tabScroll.setHorizontalScrollBarEnabled(false); tabScroll.setClipToPadding(false);
        tabScroll.addView(tabs, new HorizontalScrollView.LayoutParams(-2, -1));
        content.addView(tabScroll, new LinearLayout.LayoutParams(-1, dp(43)));
        filterBar = new LinearLayout(this); filterBar.setGravity(Gravity.CENTER_VERTICAL);
        content.addView(filterBar, new LinearLayout.LayoutParams(-1, dp(43)));
        stage = new FrameLayout(this);
        content.addView(stage, new LinearLayout.LayoutParams(-1, 0, 1));
        pager = new LinearLayout(this); pager.setGravity(Gravity.CENTER_VERTICAL);
        content.addView(pager, new LinearLayout.LayoutParams(-1, dp(40)));
        setContentView(shell);
        updateNav();
        updateTabs();
    }

    private void updateNav() {
        for (int i = 0; i < navViews.size(); i++) TvStyle.focus(navViews.get(i), section == i, false);
    }

    private TextView chip(LinearLayout row, String label, boolean selected, Runnable action) {
        TextView button = TvStyle.text(this, label, 14, TvStyle.TEXT);
        button.setId(View.generateViewId()); button.setGravity(Gravity.CENTER);
        button.setPadding(dp(13), 0, dp(13), 0);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, dp(33)); p.rightMargin = dp(8);
        row.addView(button, p); TvStyle.focus(button, selected, false);
        button.setOnClickListener(v -> action.run());
        View previous = null;
        for (int i = row.getChildCount() - 2; i >= 0; i--) if (row.getChildAt(i).isFocusable() && row.getChildAt(i).getId() != View.NO_ID) { previous = row.getChildAt(i); break; }
        if (previous != null) {
            button.setNextFocusLeftId(previous.getId()); previous.setNextFocusRightId(button.getId());
        } else button.setNextFocusLeftId(navViews.get(section).getId());
        return button;
    }

    private void updateTabs() {
        tabs.removeAllViews(); tabViews.clear();
        // 首页直接展示封面分区，不再与影视共用五个专题标签。
        tabs.setVisibility(section == 1 || section == 2 || section == 3 ? View.VISIBLE : View.GONE);
        ((View) tabs.getParent()).setVisibility(tabs.getVisibility());
        filterBar.removeAllViews(); filterBar.setVisibility(section >= 1 && section <= 3 ? View.VISIBLE : View.GONE);
        pager.removeAllViews(); pager.setVisibility(View.GONE);
        if (section == 1) {
            for (int i = 0; i < TvCatalog.LABELS.length; i++) {
                final int index = i;
                TextView tab = chip(tabs, TvCatalog.LABELS[i], i == filmType, () -> {
                    filmType = index; catalogCategory = ""; catalogPage = 1; catalog = null;
                    if (!sourcePinned) { catalogSource = ""; catalogSourceName = "自动"; }
                    updateTabs(); tabViews.get(filmType).requestFocus(); load(false);
                });
                if (i > 0) tab.setNextFocusLeftId(tabViews.get(i - 1).getId());
                tabViews.add(tab);
            }
            updateCatalogControls();
        } else if (section == 2 || section == 3) {
            if (section == 2) tabViews.add(chip(tabs, tvProviderName + " ▾", true, this::chooseTvProvider));
            if (section == 3 || "builtin".equals(tvProvider)) tabViews.add(chip(tabs, (section == 3 ? radioRegionName : tvRegionName) + " ▾", true, this::chooseRegion));
            tabViews.add(chip(tabs, directoryGroup + " ▾", false, this::chooseDirectoryGroup));
            chip(filterBar, "查找频道", false, this::findDirectory);
            directoryCounter = TvStyle.text(this, directoryStatus, 12, TvStyle.MUTED); directoryCounter.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            filterBar.addView(directoryCounter, new LinearLayout.LayoutParams(0, -1, 1));
        }
    }

    private void updateCatalogControls() {
        filterBar.removeAllViews(); pager.removeAllViews();
        chip(filterBar, catalogSourceName + " ▾", false, this::chooseSource);
        chip(filterBar, (catalog == null || catalog.categoryName.isEmpty() ? "子分类" : catalog.categoryName) + " ▾", false, this::chooseCategory);
        counter = TvStyle.text(this, "", 12, TvStyle.MUTED); counter.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        filterBar.addView(counter, new LinearLayout.LayoutParams(0, -1, 1));
        pager.setVisibility(section == 1 && catalog != null ? View.VISIBLE : View.GONE);
        if (catalog == null) return;
        counter.setText(catalog.items.size() + " 项");
        if (!catalog.notice.isEmpty()) {
            counter.setText("来源提示 ⓘ");
            TvStyle.focus(counter, false, false);
            counter.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("来源提示").setMessage(catalog.notice).setPositiveButton("关闭", null).show());
        }
        TextView previous = chip(pager, "上一页", false, () -> turnPage(-1));
        previous.setEnabled(catalogPage > 1); previous.setFocusable(catalogPage > 1); previous.setAlpha(catalogPage > 1 ? 1f : .35f);
        TextView number = TvStyle.text(this, catalogPage + " / " + catalog.pageCount, 13, TvStyle.MUTED);
        number.setId(View.generateViewId()); number.setGravity(Gravity.CENTER); TvStyle.focus(number, false, false); number.setOnClickListener(v -> pagePicker(false));
        pager.addView(number, new LinearLayout.LayoutParams(dp(98), dp(33)));
        TextView next = chip(pager, "下一页", false, () -> turnPage(1));
        next.setEnabled(catalogPage < catalog.pageCount); next.setFocusable(catalogPage < catalog.pageCount); next.setAlpha(catalogPage < catalog.pageCount ? 1f : .35f);
    }

    private void turnPage(int delta) {
        if (catalog == null || catalogPage + delta < 1 || catalogPage + delta > catalog.pageCount) return;
        catalogPage += delta; load(true);
    }

    private void chooseCategory() {
        if (catalog == null) { Toast.makeText(this, "正在读取分类，稍后重试", Toast.LENGTH_SHORT).show(); return; }
        String[] labels = new String[catalog.categories.size()]; int selected = -1;
        for (int i = 0; i < labels.length; i++) { TvCatalog.Category c = catalog.categories.get(i); labels[i] = c.name; if (c.id.equals(catalogCategory)) selected = i; }
        new AlertDialog.Builder(this).setTitle(TvCatalog.LABELS[filmType] + "分类").setSingleChoiceItems(labels, selected, (d, index) -> {
            catalogCategory = catalog.categories.get(index).id; catalogPage = 1; d.dismiss(); load(true);
        }).setNegativeButton("关闭", null).show();
    }

    private void chooseSource() {
        final int token = requestId;
        repository.sourceOptions(new TvRepository.Callback<List<String[]>>() {
            @Override public void onSuccess(List<String[]> options) {
                if (destroyed || section != 1 || token != requestId) return;
                List<String[]> all = new ArrayList<>(); all.add(new String[]{"", "自动选择"}); all.addAll(options);
                String[] labels = new String[all.size()]; int selected = 0;
                for (int i = 0; i < labels.length; i++) { labels[i] = all.get(i)[1]; if (catalogSource.equals(all.get(i)[0])) selected = i; }
                new AlertDialog.Builder(MainActivity.this).setTitle("点播来源").setSingleChoiceItems(labels, selected, (d, index) -> {
                    catalogSource = all.get(index)[0]; sourcePinned = !catalogSource.isEmpty(); catalogSourceName = all.get(index)[1]; catalogCategory = ""; catalogPage = 1; catalog = null;
                    d.dismiss(); updateTabs(); load(true);
                }).setNegativeButton("关闭", null).show();
            }
            @Override public void onError(String message) { if (!destroyed && section == 1 && token == requestId) Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show(); }
        });
    }

    private void chooseTvProvider() {
        final int token = requestId;
        repository.luoxueOptions(new TvRepository.Callback<List<String[]>>() {
            @Override public void onSuccess(List<String[]> options) {
                if (destroyed || section != 2 || token != requestId) return;
                List<String[]> values = new ArrayList<>(); values.add(new String[]{"luoxue", "洛雪聚合"});
                for (String[] row : options) values.add(new String[]{row[0], "洛雪 · " + row[1]});
                values.add(new String[]{"builtin", "国际目录"}); String[] labels = new String[values.size()]; int selected = 0;
                for (int i = 0; i < labels.length; i++) { labels[i] = values.get(i)[1]; if (tvProvider.equals(values.get(i)[0])) selected = i; }
                new AlertDialog.Builder(MainActivity.this).setTitle("直播来源").setSingleChoiceItems(labels, selected, (d, index) -> {
                    tvProvider = values.get(index)[0]; tvProviderName = values.get(index)[1]; directoryGroup = "全部"; directoryPage = 1; directoryStatus = ""; directoryItems.clear();
                    getSharedPreferences("freedy_native", MODE_PRIVATE).edit().putString("tv_provider", tvProvider).putString("tv_provider_name", tvProviderName).apply();
                    d.dismiss(); updateTabs(); load(true);
                }).setNegativeButton("关闭", null).show();
            }
            @Override public void onError(String message) { if (!destroyed && section == 2 && token == requestId) Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show(); }
        });
    }

    private void chooseDirectoryGroup() {
        java.util.LinkedHashSet<String> values = new java.util.LinkedHashSet<>(); values.add("全部");
        for (TvContent item : directoryItems) if (!item.subtitle.trim().isEmpty()) values.add(item.subtitle.trim());
        String[] labels = values.toArray(new String[0]);
        new AlertDialog.Builder(this).setTitle("频道分组").setItems(labels, (d, index) -> {
            directoryGroup = labels[index]; directoryPage = 1; directoryQuery = ""; updateTabs(); renderDirectory(true);
        }).setNegativeButton("关闭", null).show();
    }

    private String directoryQuery = "";
    private void renderDirectory(boolean focusResults) {
        List<TvContent> result = new ArrayList<>();
        for (TvContent item : directoryItems) if (("全部".equals(directoryGroup) || directoryGroup.equals(item.subtitle.trim()))
                && item.title.toLowerCase(java.util.Locale.ROOT).contains(directoryQuery)) result.add(item);
        int pages = Math.max(1, (result.size() + 39) / 40); directoryPageCount = pages; directoryPage = Math.min(directoryPage, pages);
        int pagerFocus = -1;
        for (int i = 0; i < pager.getChildCount(); i++) if (pager.getChildAt(i).isFocused()) pagerFocus = i;
        pager.removeAllViews(); pager.setVisibility(pages > 1 ? View.VISIBLE : View.GONE);
        if (pages > 1) {
            TextView previous = chip(pager, "上一页", false, () -> { if (directoryPage > 1) { directoryPage--; renderDirectory(true); } });
            previous.setEnabled(directoryPage > 1); previous.setFocusable(directoryPage > 1); previous.setAlpha(directoryPage > 1 ? 1 : .35f);
            TextView number = TvStyle.text(this, directoryPage + " / " + pages, 13, TvStyle.MUTED); number.setId(View.generateViewId()); number.setGravity(Gravity.CENTER); TvStyle.focus(number, false, false); number.setOnClickListener(v -> pagePicker(true)); pager.addView(number, new LinearLayout.LayoutParams(dp(98), dp(33)));
            TextView next = chip(pager, "下一页", false, () -> { if (directoryPage < pages) { directoryPage++; renderDirectory(true); } });
            next.setEnabled(directoryPage < pages); next.setFocusable(directoryPage < pages); next.setAlpha(directoryPage < pages ? 1 : .35f);
        }
        if (directoryCounter != null) directoryCounter.setText(directoryStatus.isEmpty() ? result.size() + " 个频道" : directoryStatus);
        int start = (directoryPage - 1) * 40;
        render(new ArrayList<>(result.subList(start, Math.min(result.size(), start + 40))), focusResults);
        if (!focusResults && pagerFocus >= 0 && pagerFocus < pager.getChildCount() && pager.getChildAt(pagerFocus).isFocusable()) pager.getChildAt(pagerFocus).requestFocus();
    }

    private void pagePicker(boolean directory) {
        int count = directory ? directoryPageCount : catalog == null ? 1 : catalog.pageCount;
        EditText field = new EditText(this); field.setInputType(InputType.TYPE_CLASS_NUMBER); field.setSingleLine(true);
        field.setText(String.valueOf(directory ? directoryPage : catalogPage)); field.selectAll(); field.setPadding(dp(20), dp(14), dp(20), dp(14));
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("跳转页码 · 1–" + count).setView(field).setPositiveButton("跳转", null).setNegativeButton("取消", null).create();
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            int value;
            try { value = Integer.parseInt(field.getText().toString().trim()); } catch (NumberFormatException err) { field.setError("请输入页码"); return; }
            if (value < 1 || value > count) { field.setError("页码应为 1–" + count); return; }
            dialog.dismiss();
            if (directory) { directoryPage = value; renderDirectory(true); } else { catalogPage = value; load(true); }
        })); dialog.show();
    }

    private void findDirectory() {
        EditText field = new EditText(this); field.setSingleLine(true); field.setHint("频道名称");
        field.setPadding(dp(20), dp(14), dp(20), dp(14));
        new AlertDialog.Builder(this).setTitle("查找频道").setView(field).setPositiveButton("查找", (d, w) -> {
            String value = field.getText().toString().trim().toLowerCase(java.util.Locale.ROOT);
            directoryQuery = value; directoryPage = 1; renderDirectory(true);
        }).setNegativeButton("取消", null).show();
    }

    private void chooseRegion() {
        if (regionDialog != null && regionDialog.isShowing()) return;
        final int targetSection = section;
        final int token = requestId;
        final boolean radio = section == 3;
        final String selectedCode = radio ? radioRegion : tvRegion;
        regionDialog = new AlertDialog.Builder(this).setTitle("选择地区")
                .setMessage("正在读取地区…").setNegativeButton("取消", null).create();
        final AlertDialog loading = regionDialog;
        loading.show();
        repository.regions(radio, new TvRepository.Callback<List<String[]>>() {
            @Override public void onSuccess(List<String[]> result) {
                if (destroyed || section != targetSection || token != requestId || !loading.isShowing()) {
                    loading.dismiss(); return;
                }
                loading.dismiss();
                List<String[]> regions = new ArrayList<>();
                if (result != null) for (String[] row : result) {
                    if (row != null && row.length >= 2 && !TextUtils.isEmpty(row[0])) regions.add(row);
                }
                if (regions.isEmpty()) { Toast.makeText(MainActivity.this, "暂无地区，请稍后重试", Toast.LENGTH_SHORT).show(); return; }
                String[] labels = new String[regions.size()];
                int selected = -1;
                for (int i = 0; i < regions.size(); i++) {
                    String[] row = regions.get(i);
                    labels[i] = row[1] + (row.length > 2 && !TextUtils.isEmpty(row[2]) ? "  ·  " + row[2] : "");
                    if (selectedCode.equalsIgnoreCase(row[0])) selected = i;
                }
                regionDialog = new AlertDialog.Builder(MainActivity.this).setTitle("选择地区")
                        .setSingleChoiceItems(labels, selected, (dialog, index) -> {
                            String[] row = regions.get(index);
                            SharedPreferences.Editor editor = getSharedPreferences("freedy_native", MODE_PRIVATE).edit();
                            if (radio) {
                                radioRegion = row[0]; radioRegionName = row[1];
                                editor.putString("radio_region", radioRegion).putString("radio_region_name", radioRegionName);
                            } else {
                                tvRegion = row[0]; tvRegionName = row[1];
                                editor.putString("tv_region", tvRegion).putString("tv_region_name", tvRegionName);
                            }
                            directoryGroup = "全部"; directoryQuery = ""; directoryPage = 1; directoryStatus = ""; directoryItems.clear();
                            editor.apply(); dialog.dismiss(); updateTabs(); load(true);
                        }).setNegativeButton("取消", null).create();
                regionDialog.show();
            }
            @Override public void onError(String message) {
                boolean active = !destroyed && loading.isShowing() && section == targetSection && token == requestId;
                loading.dismiss();
                if (active) Toast.makeText(MainActivity.this, TextUtils.isEmpty(message) ? "地区读取失败，请重试" : message, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void selectSection(int target) {
        if (target == 7) { settings(); return; }
        if (target == 6) { searchDialog(); return; }
        section = target;
        if (section == 2 || section == 3) { directoryGroup = "全部"; directoryQuery = ""; directoryPage = 1; directoryStatus = ""; directoryItems.clear(); }
        updateNav(); updateTabs(); load(true);
    }

    private void load(boolean focusResults) {
        final int token = ++requestId;
        repository.cancelPending(); firstCard = null; visible = new ArrayList<>();
        heading.setText(section == 0 ? "精选推荐" : section == 1 ? TvCatalog.LABELS[filmType] : section == 6 ? "搜索 · " + query : NAV[section]);
        if (section == 0) { loadHome(token); return; }
        if (section == 1) { loadCatalog(token, focusResults); return; }
        if (section == 2 && !"builtin".equals(tvProvider)) { loadLuoxue(token, focusResults); return; }
        firstCard = null;
        visible = new ArrayList<>();
        showStatus("正在加载…", false);
        TvRepository.Callback<List<TvContent>> callback = new TvRepository.Callback<List<TvContent>>() {
            private boolean receivedResults;
            @Override public void onSuccess(List<TvContent> items) {
                if (destroyed || token != requestId) return;
                List<TvContent> snapshot = items == null ? new ArrayList<>() : items;
                if (section == 2 || section == 3) {
                    directoryItems = new ArrayList<>(snapshot); renderDirectory(focusResults && !receivedResults);
                } else render(snapshot, focusResults && !receivedResults);
                if (!snapshot.isEmpty()) receivedResults = true;
            }
            @Override public void onError(String message) {
                if (destroyed || token != requestId || receivedResults) return;
                showStatus(TextUtils.isEmpty(message) ? "暂时无法连接" : message, true);
            }
        };
        if (section == 4) callback.onSuccess(store.favorites());
        else if (section == 5) callback.onSuccess(store.history());
        else if (section == 2) repository.live(tvRegion, callback);
        else if (section == 3) repository.radio(radioRegion, callback);
        else if (section == 6) repository.search(query, callback);
        else callback.onSuccess(new ArrayList<>());
    }

    private void loadLuoxue(int token, boolean focusResults) {
        showStatus("正在加载…", false); pager.setVisibility(View.GONE);
        repository.luoxue("luoxue".equals(tvProvider) ? "" : tvProvider, new TvRepository.Callback<LuoxueDirectory.Result>() {
            private boolean received;
            @Override public void onSuccess(LuoxueDirectory.Result result) {
                if (destroyed || requestId != token || section != 2) return;
                directoryItems = result.items;
                directoryStatus = result.items.size() + " 个频道 · " + result.settled + "/" + result.total + " 来源" + (result.failed > 0 ? " · " + result.failed + " 不可用" : "");
                renderDirectory(focusResults && !received); received = true;
            }
            @Override public void onError(String message) { if (!destroyed && requestId == token && section == 2 && !received) showStatus(message, true); }
        });
    }

    private void loadCatalog(int token, boolean focusResults) {
        showStatus("正在加载…", false); pager.setVisibility(View.GONE);
        repository.catalog(TvCatalog.TYPES[filmType], catalogSource, catalogCategory, catalogPage, new TvRepository.Callback<TvCatalog.Page>() {
            @Override public void onSuccess(TvCatalog.Page page) {
                if (destroyed || token != requestId || section != 1) return;
                catalog = page;
                // 翻页保持已选来源、实际子分类，避免同一页号切换到另一片库。
                catalogSource = page.sourceKey; catalogSourceName = page.sourceName; catalogCategory = page.category;
                updateCatalogControls(); render(page.items, focusResults);
            }
            @Override public void onError(String message) {
                if (!destroyed && token == requestId && section == 1) showStatus(message, true);
            }
        });
    }

    private void loadHome(int token) {
        firstCard = null; stage.removeAllViews(); pager.setVisibility(View.GONE);
        ScrollView scroll = new ScrollView(this); scroll.setClipChildren(false); scroll.setClipToPadding(false);
        LinearLayout rows = new LinearLayout(this); rows.setOrientation(LinearLayout.VERTICAL);
        rows.setPadding(dp(4), dp(3), dp(8), dp(14)); rows.setClipChildren(false);
        scroll.addView(rows, new ScrollView.LayoutParams(-1, -2)); stage.addView(scroll); currentScroll = scroll;
        List<TvContent> history = store.history();
        if (!history.isEmpty()) {
            LinearLayout recent = homeRow(rows, "继续观看", -1);
            fillHomeRow(recent, history.subList(0, Math.min(10, history.size())), token);
        }
        for (int i = 0; i < KINDS.length; i++) {
            final int index = i; final LinearLayout row = homeRow(rows, LABELS[i], i);
            TextView loading = TvStyle.text(this, "加载中…", 13, TvStyle.MUTED); row.addView(loading);
            repository.home(KINDS[i], new TvRepository.Callback<List<TvContent>>() {
                @Override public void onSuccess(List<TvContent> items) {
                    if (destroyed || requestId != token || section != 0) return;
                    if (items.isEmpty()) { row.removeAllViews(); homeRetry(row, token, index); }
                    else fillHomeRow(row, items.subList(0, Math.min(10, items.size())), token);
                }
                @Override public void onError(String message) {
                    if (!destroyed && requestId == token && section == 0) { row.removeAllViews(); homeRetry(row, token, index); }
                }
            });
        }
    }

    private LinearLayout homeRow(LinearLayout rows, String label, int index) {
        LinearLayout head = new LinearLayout(this); head.setGravity(Gravity.CENTER_VERTICAL);
        TextView name = TvStyle.text(this, label, 18, TvStyle.TEXT); name.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        head.addView(name, new LinearLayout.LayoutParams(0, dp(38), 1));
        if (index >= 0) chip(head, "更多 ›", false, () -> {
            section = 1; filmType = index == 1 ? 0 : index == 3 ? 4 : index == 4 ? 3 : 1;
            catalogCategory = ""; catalogPage = 1; catalog = null;
            if (!sourcePinned) { catalogSource = ""; catalogSourceName = "自动"; }
            updateNav(); updateTabs(); load(true);
        });
        rows.addView(head);
        HorizontalScrollView strip = new HorizontalScrollView(this); strip.setHorizontalScrollBarEnabled(false);
        strip.setClipChildren(false); strip.setClipToPadding(false); strip.setPadding(dp(3), dp(6), dp(6), dp(18));
        LinearLayout row = new LinearLayout(this); row.setClipChildren(false); strip.addView(row);
        rows.addView(strip, new LinearLayout.LayoutParams(-1, dp(230)));
        return row;
    }

    private void homeRetry(LinearLayout row, int token, int index) {
        TextView retry = chip(row, "重新加载", false, () -> {
            row.removeAllViews(); TextView loading = TvStyle.text(this, "加载中…", 13, TvStyle.MUTED); row.addView(loading);
            repository.home(KINDS[index], new TvRepository.Callback<List<TvContent>>() {
                @Override public void onSuccess(List<TvContent> result) {
                    if (destroyed || requestId != token || section != 0) return;
                    if (result.isEmpty()) { row.removeAllViews(); homeRetry(row, token, index); }
                    else fillHomeRow(row, result.subList(0, Math.min(10, result.size())), token);
                }
                @Override public void onError(String message) { if (!destroyed && requestId == token && section == 0) { row.removeAllViews(); homeRetry(row, token, index); } }
            });
        });
        retry.setNextFocusLeftId(navViews.get(0).getId());
    }

    private void fillHomeRow(LinearLayout row, List<TvContent> items, int token) {
        if (destroyed || requestId != token || section != 0) return;
        boolean hadFocus = row.hasFocus(); row.removeAllViews(); View first = null;
        int available = getResources().getDisplayMetrics().widthPixels - dp(190);
        int width = Math.max(dp(84), Math.min(dp(110), available / 5 - dp(12)));
        for (TvContent item : items) {
            LinearLayout tile = card(item, width); tile.setId(View.generateViewId());
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(width, -2); p.rightMargin = dp(12);
            row.addView(tile, p); tile.setOnClickListener(v -> PlayerActivity.open(this, item, items));
            tile.setOnLongClickListener(v -> { boolean added = store.toggleFavorite(item); Toast.makeText(this, added ? "已加入收藏" : "已取消收藏", Toast.LENGTH_SHORT).show(); return true; });
            if (first == null) { first = tile; tile.setNextFocusLeftId(navViews.get(0).getId()); }
        }
        if (firstCard == null && first != null) { firstCard = first; for (TextView nav : navViews) nav.setNextFocusRightId(first.getId()); }
        if (hadFocus && first != null) first.requestFocus();
    }

    private void showStatus(String message, boolean retry) {
        currentScroll = null;
        stage.removeAllViews();
        if (!retry && "正在加载…".equals(message)) {
            LinearLayout skeletons = new LinearLayout(this);
            skeletons.setPadding(dp(3), dp(12), 0, 0);
            for (int i = 0; i < 5; i++) {
                View skeleton = new View(this);
                skeleton.setBackground(TvStyle.panel(TvStyle.PANEL, 0, 0, dp(9)));
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(212), 1);
                p.rightMargin = dp(12);
                skeletons.addView(skeleton, p);
            }
            stage.addView(skeletons, new FrameLayout.LayoutParams(-1, -2));
            TextView loading = TvStyle.text(this, message, 14, TvStyle.MUTED);
            FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.START);
            p.bottomMargin = dp(16);
            stage.addView(loading, p);
            if (getCurrentFocus() == null) navViews.get(section).requestFocus();
            return;
        }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL); box.setGravity(Gravity.CENTER);
        TextView text = TvStyle.text(this, message, 17, TvStyle.MUTED);
        text.setGravity(Gravity.CENTER); text.setMaxLines(3);
        box.addView(text, new LinearLayout.LayoutParams(-1, dp(80)));
        TextView retryButton = null;
        if (retry) {
            TextView button = TvStyle.text(this, "重试", 17, TvStyle.GREEN);
            button.setGravity(Gravity.CENTER); TvStyle.focus(button, false, false);
            box.addView(button, new LinearLayout.LayoutParams(dp(130), dp(44)));
            button.setOnClickListener(v -> load(true));
            retryButton = button;
        }
        stage.addView(box, new FrameLayout.LayoutParams(-1, -1));
        if (retryButton != null) retryButton.requestFocus();
    }

    private void render(List<TvContent> items, boolean focusResults) {
        // 搜索会分批返回完整快照，重建封面前保留遥控器焦点与滚动位置。
        View focused = getCurrentFocus();
        String focusedKey = focused != null && focused.getTag() instanceof String ? (String) focused.getTag() : null;
        boolean focusWasInResults = currentScroll != null && currentScroll.hasFocus();
        int scrollPosition = currentScroll == null ? 0 : currentScroll.getScrollY();
        visible = new ArrayList<>(items);
        if (items.isEmpty()) {
            String empty = section == 4 ? "长按封面可加入收藏" : section == 5 ? "播放过的节目会出现在这里" : "暂无内容";
            showStatus(empty, section != 4 && section != 5);
            if (section == 4 || section == 5) navViews.get(section).requestFocus();
            return;
        }
        stage.removeAllViews();
        ScrollView scroll = new ScrollView(this);
        scroll.setClipToPadding(false); scroll.setClipChildren(false);
        scroll.setPadding(dp(4), dp(9), dp(8), dp(16));
        scroll.setFillViewport(false);
        GridLayout grid = new GridLayout(this);
        grid.setColumnCount(5); grid.setClipChildren(false); grid.setClipToPadding(false);
        int available = getResources().getDisplayMetrics().widthPixels - dp(190);
        int columns = available >= dp(600) ? 5 : 4;
        grid.setColumnCount(columns);
        int cardWidth = Math.max(dp(72), available / columns - dp(12));
        final List<View> cards = new ArrayList<>();
        View restoredCard = null;
        for (int i = 0; i < items.size(); i++) {
            TvContent item = items.get(i);
            LinearLayout card = card(item, cardWidth);
            card.setId(View.generateViewId());
            card.setTag(item.key());
            if (item.key().equals(focusedKey)) restoredCard = card;
            GridLayout.LayoutParams p = new GridLayout.LayoutParams();
            p.width = cardWidth; p.height = ViewGroup.LayoutParams.WRAP_CONTENT;
            p.setMargins(dp(3), dp(3), dp(9), dp(15));
            grid.addView(card, p); cards.add(card);
            card.setOnClickListener(v -> PlayerActivity.open(MainActivity.this, item, visible));
            card.setOnLongClickListener(v -> {
                boolean wasFavorite = store.isFavorite(item);
                store.toggleFavorite(item);
                Toast.makeText(this, wasFavorite ? "已取消收藏" : "已加入收藏", Toast.LENGTH_SHORT).show();
                if (section == 4) load(true);
                return true;
            });
        }
        for (int i = 0; i < cards.size(); i++) {
            View v = cards.get(i);
            if (i % columns == 0) v.setNextFocusLeftId(navViews.get(section).getId());
            if (i >= columns) v.setNextFocusUpId(cards.get(i - columns).getId());
            else if (filterBar.getVisibility() == View.VISIBLE && filterBar.getChildCount() > 0) v.setNextFocusUpId(filterBar.getChildAt(0).getId());
            else if (!tabViews.isEmpty()) v.setNextFocusUpId(tabViews.get(Math.min(filmType, tabViews.size() - 1)).getId());
            if (i + columns < cards.size()) v.setNextFocusDownId(cards.get(i + columns).getId());
            else if (pager.getVisibility() == View.VISIBLE) {
                for (int j = 0; j < pager.getChildCount(); j++) if (pager.getChildAt(j).isFocusable()) { v.setNextFocusDownId(pager.getChildAt(j).getId()); break; }
            }
        }
        firstCard = cards.get(0);
        for (int i = 0; i < filterBar.getChildCount(); i++) filterBar.getChildAt(i).setNextFocusDownId(firstCard.getId());
        for (int i = 0; i < pager.getChildCount(); i++) pager.getChildAt(i).setNextFocusUpId(cards.get(cards.size() - 1).getId());
        for (TextView nav : navViews) nav.setNextFocusRightId(firstCard.getId());
        for (View tab : tabViews) tab.setNextFocusDownId(filterBar.getVisibility() == View.VISIBLE && filterBar.getChildCount() > 0 ? filterBar.getChildAt(0).getId() : firstCard.getId());
        scroll.addView(grid, new ScrollView.LayoutParams(-1, -2));
        stage.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
        currentScroll = scroll;
        if (focusWasInResults) {
            (restoredCard != null ? restoredCard : firstCard).requestFocus();
        } else if (focusResults) {
            firstCard.requestFocus();
        } else if (focused != null && focused.isAttachedToWindow()) {
            focused.requestFocus();
        }
        // 布局完成后还原偏移，防止批次刷新把已浏览的位置拉回顶部。
        if (!focusResults || focusWasInResults) scroll.post(() -> {
            if (!destroyed && currentScroll == scroll) scroll.scrollTo(0, scrollPosition);
        });
    }

    private LinearLayout card(TvContent item, int width) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL); card.setPadding(dp(3), dp(3), dp(3), dp(6));
        TvStyle.focus(card, false, true);
        FrameLayout cover = new FrameLayout(this);
        cover.setBackground(TvStyle.panel(TvStyle.PANEL, 0, 0, dp(6))); cover.setClipToOutline(true);
        boolean landscape = section == 2 || section == 3;
        card.addView(cover, new LinearLayout.LayoutParams(-1, landscape ? width * 3 / 4 : width * 3 / 2));
        TextView placeholder = TvStyle.text(this, item.title, landscape ? 19 : 16, TvStyle.MUTED);
        placeholder.setGravity(Gravity.CENTER); placeholder.setPadding(dp(8), dp(8), dp(8), dp(8));
        cover.addView(placeholder, new FrameLayout.LayoutParams(-1, -1));
        ImageView image = new ImageView(this);
        image.setScaleType(landscape ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
        image.setContentDescription(item.title);
        cover.addView(image, new FrameLayout.LayoutParams(-1, -1));
        loadImage(image, item.poster);
        TextView title = TvStyle.text(this, item.title, 13, TvStyle.TEXT);
        title.setSingleLine(true); title.setEllipsize(TextUtils.TruncateAt.END);
        title.setPadding(dp(4), dp(7), dp(4), dp(2));
        card.addView(title, new LinearLayout.LayoutParams(-1, -2));
        card.setContentDescription(item.title + "，确认播放，长按收藏");
        return card;
    }

    private void loadImage(ImageView image, String url) {
        if (TextUtils.isEmpty(url) || destroyed) return;
        Uri uri = Uri.parse(url);
        if (!"https".equalsIgnoreCase(uri.getScheme()) && !"http".equalsIgnoreCase(uri.getScheme())) return;
        image.setTag(url);
        Bitmap cached = imageCache.get(url);
        if (cached != null) { image.setImageBitmap(cached); return; }
        synchronized (imageWaiters) {
            List<java.lang.ref.WeakReference<ImageView>> waiting = imageWaiters.get(url);
            if (waiting != null) { waiting.add(new java.lang.ref.WeakReference<>(image)); return; }
            waiting = new ArrayList<>(); waiting.add(new java.lang.ref.WeakReference<>(image)); imageWaiters.put(url, waiting);
        }
        images.execute(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setConnectTimeout(8000); connection.setReadTimeout(8000);
                connection.setRequestProperty("User-Agent", "FreeDY-TV/2.0");
                connection.setInstanceFollowRedirects(true);
                if (connection.getResponseCode() != 200) return;
                // 先读取尺寸并按电视卡片大小采样，避免大海报耗尽盒子内存。
                java.io.InputStream stream = connection.getInputStream();
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n, total = 0;
                try { while ((n = stream.read(buf)) != -1) { total += n; if (total > 3 * 1024 * 1024) return; out.write(buf, 0, n); } }
                finally { stream.close(); }
                byte[] bytes = out.toByteArray();
                BitmapFactory.Options options = new BitmapFactory.Options(); options.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
                if (options.outWidth <= 0 || options.outHeight <= 0) return;
                options.inSampleSize = 1;
                while (options.outWidth / options.inSampleSize > 480 || options.outHeight / options.inSampleSize > 720) options.inSampleSize *= 2;
                options.inJustDecodeBounds = false; options.inPreferredConfig = Bitmap.Config.RGB_565;
                Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
                if (bitmap == null) return;
                imageCache.put(url, bitmap);
                List<java.lang.ref.WeakReference<ImageView>> waiting;
                synchronized (imageWaiters) { waiting = imageWaiters.remove(url); }
                main.post(() -> {
                    if (destroyed || waiting == null) return;
                    for (java.lang.ref.WeakReference<ImageView> reference : waiting) {
                        ImageView target = reference.get();
                        if (target != null && target.isAttachedToWindow() && url.equals(target.getTag())) target.setImageBitmap(bitmap);
                    }
                });
            } catch (Exception ignored) { /* 海报失败时保留标题占位，不影响节目操作。 */ }
            finally { if (connection != null) connection.disconnect(); synchronized (imageWaiters) { imageWaiters.remove(url); } }
        });
    }

    private void searchDialog() {
        EditText field = new EditText(this);
        field.setSingleLine(true); field.setText(query); field.setTextColor(TvStyle.TEXT);
        field.setHintTextColor(TvStyle.MUTED); field.setHint("输入影片或剧集名称");
        field.setInputType(InputType.TYPE_CLASS_TEXT); field.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        field.setPadding(dp(20), dp(15), dp(20), dp(15));
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("搜索")
                .setView(field).setNegativeButton("取消", null).setPositiveButton("搜索", null).create();
        dialog.setOnShowListener(d -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> performSearch(field, dialog));
            field.setOnEditorActionListener((v, action, event) -> {
                if (action == EditorInfo.IME_ACTION_SEARCH) { performSearch(field, dialog); return true; } return false;
            });
            field.requestFocus();
        });
        dialog.show();
    }

    private void performSearch(EditText field, AlertDialog dialog) {
        String value = field.getText().toString().trim();
        if (value.isEmpty()) { field.setError("请输入名称"); return; }
        query = value; section = 6; dialog.dismiss(); updateNav(); updateTabs(); load(true);
    }

    private void settings() {
        SharedPreferences prefs = getSharedPreferences("freedy_native", MODE_PRIVATE);
        String version = "";
        try { version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception ignored) { }
        new AlertDialog.Builder(this).setTitle("FreeDY TV · " + version)
                .setMessage("Android " + Build.VERSION.RELEASE + "  ·  " + Build.MODEL + "\n\n" + prefs.getString("base_url", TvRepository.BASE_URL))
                .setPositiveButton("修改站点", (d, w) -> editSite())
                .setNeutralButton("清除海报缓存", (d, w) -> { imageCache.evictAll(); Toast.makeText(this, "海报缓存已清除", Toast.LENGTH_SHORT).show(); })
                .setNegativeButton("关闭", null).show();
    }

    private void editSite() {
        SharedPreferences prefs = getSharedPreferences("freedy_native", MODE_PRIVATE);
        EditText field = new EditText(this);
        field.setSingleLine(true); field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setText(prefs.getString("base_url", TvRepository.BASE_URL));
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("站点地址")
                .setView(field).setPositiveButton("保存", null).setNegativeButton("取消", null).create();
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String value = field.getText().toString().trim();
            Uri uri = Uri.parse(value);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || TextUtils.isEmpty(uri.getHost()) || uri.getUserInfo() != null
                    || uri.getQuery() != null || uri.getFragment() != null || (!TextUtils.isEmpty(uri.getPath()) && !"/".equals(uri.getPath()))) {
                field.setError("请输入 HTTPS 站点根地址"); return;
            }
            while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
            prefs.edit().putString("base_url", value).apply();
            repository.close(); repository = new TvRepository(this);
            dialog.dismiss(); load(true);
        }));
        dialog.show();
    }

    @Override protected void onResume() {
        super.onResume();
        if (store != null && (section == 4 || section == 5)) load(true);
    }

    @Override public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_SEARCH) { searchDialog(); return true; }
        if (keyCode == KeyEvent.KEYCODE_MENU) { settings(); return true; }
        return super.onKeyDown(keyCode, event);
    }

    @Override @SuppressWarnings("deprecation") public void onBackPressed() {
        if (section != 0) { section = 0; updateNav(); updateTabs(); load(true); return; }
        new AlertDialog.Builder(this).setTitle("退出 FreeDY？")
                .setPositiveButton("退出", (d, w) -> finish()).setNegativeButton("继续观看", null).show();
    }

    @Override protected void onDestroy() {
        destroyed = true; requestId++; repository.close(); images.shutdownNow();
        if (regionDialog != null) regionDialog.dismiss();
        main.removeCallbacksAndMessages(null); imageCache.evictAll(); synchronized (imageWaiters) { imageWaiters.clear(); }
        super.onDestroy();
    }
}
