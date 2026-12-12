package kr.sysmon.monitor;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.List;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {
    private static final int BG = 0xFF0E1116;
    private static final int CARD = 0xFF181C24;
    private static final int TEXT = 0xFFE8ECF2;
    private static final int SUB = 0xFF8A94A6;
    private static final int C_RAM = 0xFF4FC3F7;
    private static final int C_SWAP = 0xFFBA68C8;
    private static final int C_CPU = 0xFFFFB74D;
    private static final int C_TEMP = 0xFFEF5350;
    private static final int C_OK = 0xFF66BB6A;

    private static final int HISTORY = 120; // 2분 (1초 간격)

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean running = false;
    private float dp;

    private ActivityManager am;
    private int cores;
    private long[] maxFreqs;

    // RAM
    private TextView ramBig, ramPct, ramDetail;
    private ProgressBar ramBar;
    private GraphView ramGraph;
    // 가상 램
    private TextView swapBig, swapPct, swapDetail;
    private ProgressBar swapBar;
    private GraphView swapGraph;
    // CPU
    private TextView cpuName, cpuInfo, gpuText, coreText;
    private GraphView cpuGraph;
    // 기타
    private TextView etcText;
    private GraphView tempGraph;

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            update();
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        dp = getResources().getDisplayMetrics().density;
        am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
        cores = Hw.coreCount();
        maxFreqs = new long[cores];
        for (int i = 0; i < cores; i++) maxFreqs[i] = Hw.maxFreq(i);

        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.setFillViewport(true);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int p = px(16);
        root.setPadding(p, px(20), p, px(28));
        scroll.addView(root);

        // ---- 헤더 ----
        TextView title = text("폰 모니터", 26, TEXT, true);
        root.addView(title);
        String dev = cap(Build.MANUFACTURER) + " " + Build.MODEL;
        TextView sub = text(dev + "  ·  Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")", 13, SUB, false);
        sub.setPadding(0, px(2), 0, px(12));
        root.addView(sub);

        // ---- RAM ----
        LinearLayout ram = card(root, "RAM (실제 메모리)", C_RAM);
        LinearLayout row = hrow(ram);
        ramBig = text("-", 28, TEXT, true);
        row.addView(ramBig, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        ramPct = text("-", 28, C_RAM, true);
        row.addView(ramPct);
        ramBar = bar(ram, C_RAM);
        ramDetail = text("", 13, SUB, false);
        ram.addView(ramDetail);
        ramGraph = new GraphView(this, "RAM 사용률 (최근 2분)", C_RAM, 0, 100, "%", HISTORY);
        addGraph(ram, ramGraph);

        // ---- 가상 램 ----
        LinearLayout sw = card(root, "가상 램 (스왑 / RAM Plus)", C_SWAP);
        row = hrow(sw);
        swapBig = text("-", 28, TEXT, true);
        row.addView(swapBig, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        swapPct = text("-", 28, C_SWAP, true);
        row.addView(swapPct);
        swapBar = bar(sw, C_SWAP);
        swapDetail = text("", 13, SUB, false);
        sw.addView(swapDetail);
        swapGraph = new GraphView(this, "가상 램 사용률 (최근 2분)", C_SWAP, 0, 100, "%", HISTORY);
        addGraph(sw, swapGraph);

        // ---- CPU ----
        LinearLayout cpu = card(root, "CPU / 칩셋", C_CPU);
        cpuName = text("-", 22, TEXT, true);
        cpu.addView(cpuName);
        cpuInfo = text("", 13, SUB, false);
        cpuInfo.setPadding(0, px(4), 0, 0);
        cpu.addView(cpuInfo);
        gpuText = text("GPU: 확인 중…", 13, SUB, false);
        cpu.addView(gpuText);
        cpuGraph = new GraphView(this, "CPU 클럭 부하 (최대 대비 평균)", C_CPU, 0, 100, "%", HISTORY);
        addGraph(cpu, cpuGraph);
        TextView coreTitle = text("코어별 현재 클럭", 13, SUB, false);
        coreTitle.setPadding(0, px(10), 0, px(4));
        cpu.addView(coreTitle);
        coreText = text("", 13, TEXT, false);
        coreText.setTypeface(Typeface.MONOSPACE);
        cpu.addView(coreText);
        TextView note = text("※ 안드로이드 8부터 일반 앱은 CPU 사용률(%)을 직접 읽을 수 없어서, "
                + "각 코어의 실시간 클럭이 최대 클럭의 몇 %인지로 부하를 보여줘요.", 11, 0xFF6B7385, false);
        note.setPadding(0, px(10), 0, 0);
        cpu.addView(note);

        // ---- 배터리 / 저장공간 ----
        LinearLayout etc = card(root, "배터리 · 저장공간", C_TEMP);
        etcText = text("", 14, TEXT, false);
        etcText.setLineSpacing(px(3), 1f);
        etc.addView(etcText);
        tempGraph = new GraphView(this, "배터리 온도 (최근 2분)", C_TEMP, 20, 50, "°", HISTORY);
        addGraph(etc, tempGraph);

        setContentView(scroll);

        fillStaticCpu();
        new Thread(new Runnable() {
            @Override
            public void run() {
                final String gpu = Hw.gpuRenderer();
                handler.post(new Runnable() {
                    @Override
                    public void run() {
                        gpuText.setText("GPU: " + (gpu != null ? gpu : "확인 불가"));
                    }
                });
            }
        }, "gpu-probe").start();
    }

    @Override
    protected void onResume() {
        super.onResume();
        running = true;
        handler.removeCallbacks(tick);
        handler.post(tick);
    }

    @Override
    protected void onPause() {
        super.onPause();
        running = false;
        handler.removeCallbacks(tick);
    }

    // ================= 데이터 =================

    private void fillStaticCpu() {
        Hw.Soc s = Hw.soc();
        cpuName.setText(s.name);
        StringBuilder sb = new StringBuilder();
        sb.append("제조사: ").append(s.vendor).append('\n');
        if (s.code != null && s.code.length() > 0 && !s.code.equalsIgnoreCase(s.name))
            sb.append("칩셋 코드: ").append(s.code).append('\n');
        sb.append("코어: ").append(cores).append("개");
        String abi = Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "";
        if (abi.length() > 0) sb.append("  ·  ").append(abi);
        List<String> clusters = Hw.clusterSummary(cores);
        for (String c : clusters) sb.append("\n  ").append(c);
        cpuInfo.setText(sb.toString());
    }

    private void update() {
        // ---- RAM ----
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        Map<String, Long> m = Hw.memInfo();
        long total = mi.totalMem;
        long avail = mi.availMem;
        long used = total - avail;
        float ramP = total > 0 ? used * 100f / total : 0;
        ramBig.setText(gb(used) + " / " + gb(total));
        ramPct.setText(String.format(Locale.US, "%.0f%%", ramP));
        ramBar.setProgress(Math.round(ramP * 10));
        StringBuilder rd = new StringBuilder();
        rd.append("사용 가능 ").append(gb(avail));
        Long cached = m.get("Cached");
        if (cached != null) rd.append("  ·  캐시 ").append(gb(cached * 1024));
        rd.append("\n제품 표기 용량 약 ").append(Hw.marketedGb(total)).append(" GB")
          .append(" (시스템 예약분 제외하고 보여서 조금 작게 나와요)");
        rd.append("\n메모리 부족 기준 ").append(gb(mi.threshold)).append("  ·  상태: ");
        rd.append(mi.lowMemory ? "⚠ 메모리 부족" : "정상");
        ramDetail.setText(rd.toString());
        ramGraph.push(ramP, String.format(Locale.US, "%.1f%%", ramP));

        // ---- 가상 램 ----
        Long st = m.get("SwapTotal");
        Long sf = m.get("SwapFree");
        long swapTotal = st == null ? 0 : st * 1024;
        long swapFree = sf == null ? 0 : sf * 1024;
        if (swapTotal > 0) {
            long su = swapTotal - swapFree;
            float sp = su * 100f / swapTotal;
            swapBig.setText(gb(su) + " / " + gb(swapTotal));
            swapPct.setText(String.format(Locale.US, "%.0f%%", sp));
            swapBar.setProgress(Math.round(sp * 10));
            StringBuilder sd = new StringBuilder();
            String kind = Hw.swapKinds();
            sd.append("방식: ").append(kind != null ? kind : "스왑");
            sd.append("\n남은 가상 램 ").append(gb(swapFree));
            sd.append("\nRAM + 가상 램 합계 ").append(gb(total + swapTotal));
            sd.append("\n삼성 'RAM Plus', 샤오미 '메모리 확장' 같은 기능은 여기(스왑)에 포함돼요.");
            swapDetail.setText(sd.toString());
            swapGraph.push(sp, String.format(Locale.US, "%.1f%%", sp));
        } else {
            swapBig.setText("꺼져 있음");
            swapPct.setText("");
            swapBar.setProgress(0);
            swapDetail.setText("이 폰은 가상 램(스왑)이 설정되어 있지 않거나 꺼져 있어요.");
            swapGraph.push(0, "0%");
        }

        // ---- CPU ----
        double sumRatio = 0;
        int counted = 0;
        StringBuilder cs = new StringBuilder();
        for (int i = 0; i < cores; i++) {
            boolean on = Hw.online(i);
            long cur = on ? Hw.curFreq(i) : 0;
            long mx = maxFreqs[i];
            if (mx <= 0) { mx = Hw.maxFreq(i); maxFreqs[i] = mx; }
            String f;
            if (!on) f = "  꺼짐 ";
            else if (cur <= 0) f = "  -    ";
            else f = String.format(Locale.US, "%4.2fGHz", cur / 1e6);
            int pct = (cur > 0 && mx > 0) ? (int) Math.round(cur * 100.0 / mx) : 0;
            cs.append(String.format(Locale.US, "cpu%-2d %s %s %3d%%", i, f, miniBar(pct), pct));
            if (i < cores - 1) cs.append('\n');
            if (on && cur > 0 && mx > 0) { sumRatio += (double) cur / mx; counted++; }
            else if (!on) counted++; // 꺼진 코어 = 0% 부하
        }
        coreText.setText(cs.toString());
        if (counted > 0) {
            float cpuP = (float) (sumRatio * 100 / counted);
            cpuGraph.push(cpuP, String.format(Locale.US, "%.0f%%", cpuP));
        } else {
            cpuGraph.push(0, "읽기 불가");
        }

        // ---- 배터리 / 저장공간 ----
        Intent bi = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        StringBuilder e = new StringBuilder();
        if (bi != null) {
            int lvl = bi.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = bi.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            int temp = bi.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Integer.MIN_VALUE);
            int status = bi.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL;
            if (lvl >= 0) e.append("배터리 ").append(lvl * 100 / Math.max(scale, 1)).append('%')
                    .append(charging ? " (충전 중)" : "");
            if (temp != Integer.MIN_VALUE) {
                float t = temp / 10f;
                e.append("  ·  온도 ").append(String.format(Locale.US, "%.1f°C", t));
                tempGraph.push(t, String.format(Locale.US, "%.1f°C", t));
            }
        }
        try {
            StatFs fs = new StatFs(Environment.getDataDirectory().getPath());
            long tot = fs.getTotalBytes();
            long free = fs.getAvailableBytes();
            e.append("\n저장공간 ").append(gb(tot - free)).append(" / ").append(gb(tot))
             .append(" 사용 (남음 ").append(gb(free)).append(')');
        } catch (Throwable ignored) {}
        etcText.setText(e.toString());
    }

    // ================= UI 헬퍼 =================

    private LinearLayout card(LinearLayout parent, String title, int accent) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(CARD);
        bg.setCornerRadius(px(18));
        c.setBackground(bg);
        int p = px(16);
        c.setPadding(p, p, p, p);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = px(14);
        parent.addView(c, lp);

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        View dot = new View(this);
        GradientDrawable dd = new GradientDrawable();
        dd.setShape(GradientDrawable.OVAL);
        dd.setColor(accent);
        dot.setBackground(dd);
        LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams(px(9), px(9));
        dl.rightMargin = px(8);
        head.addView(dot, dl);
        head.addView(text(title, 14, SUB, true));
        head.setPadding(0, 0, 0, px(8));
        c.addView(head);
        return c;
    }

    private LinearLayout hrow(LinearLayout parent) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.BOTTOM);
        parent.addView(r);
        return r;
    }

    private ProgressBar bar(LinearLayout parent, int color) {
        ProgressBar pb = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        pb.setMax(1000);
        pb.setProgressTintList(ColorStateList.valueOf(color));
        pb.setProgressBackgroundTintList(ColorStateList.valueOf(0xFF2A303C));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, px(10));
        lp.topMargin = px(6);
        lp.bottomMargin = px(8);
        parent.addView(pb, lp);
        return pb;
    }

    private void addGraph(LinearLayout parent, GraphView g) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = px(12);
        parent.addView(g, lp);
    }

    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private int px(float v) { return Math.round(v * dp); }

    private static String gb(long bytes) {
        double g = bytes / 1073741824.0;
        if (g < 1) return String.format(Locale.US, "%.0f MB", bytes / 1048576.0);
        return String.format(Locale.US, "%.2f GB", g);
    }

    private static String miniBar(int pct) {
        int n = Math.max(0, Math.min(10, Math.round(pct / 10f)));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 10; i++) sb.append(i < n ? '█' : '░');
        return sb.toString();
    }

    private static String cap(String s) {
        if (s == null || s.length() == 0) return "";
        return Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }
}
