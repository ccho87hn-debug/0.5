package kr.sysmon.monitor;

import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES20;
import android.os.Build;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** 하드웨어 정보 읽기 (/proc, /sys, 시스템 속성). */
public final class Hw {
    private Hw() {}

    // ---------- 파일/속성 ----------

    static String readFirstLine(String path) {
        BufferedReader br = null;
        try {
            br = new BufferedReader(new FileReader(path));
            String s = br.readLine();
            return s == null ? null : s.trim();
        } catch (Throwable t) {
            return null;
        } finally {
            if (br != null) try { br.close(); } catch (Throwable ignored) {}
        }
    }

    static List<String> readLines(String path) {
        List<String> out = new ArrayList<String>();
        BufferedReader br = null;
        try {
            br = new BufferedReader(new FileReader(path));
            String s;
            while ((s = br.readLine()) != null) out.add(s);
        } catch (Throwable ignored) {
        } finally {
            if (br != null) try { br.close(); } catch (Throwable ignored) {}
        }
        return out;
    }

    static long readLong(String path) {
        String s = readFirstLine(path);
        if (s == null) return -1;
        try { return Long.parseLong(s); } catch (Throwable t) { return -1; }
    }

    static String prop(String key) {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            String v = (String) sp.getMethod("get", String.class).invoke(null, key);
            if (v != null && v.length() > 0) return v;
        } catch (Throwable ignored) {}
        BufferedReader br = null;
        try {
            Process p = Runtime.getRuntime().exec(new String[]{"getprop", key});
            br = new BufferedReader(new InputStreamReader(p.getInputStream()));
            String v = br.readLine();
            if (v != null && v.trim().length() > 0) return v.trim();
        } catch (Throwable ignored) {
        } finally {
            if (br != null) try { br.close(); } catch (Throwable ignored) {}
        }
        return "";
    }

    // ---------- 메모리 ----------

    /** /proc/meminfo 를 kB 단위 맵으로. */
    static Map<String, Long> memInfo() {
        Map<String, Long> m = new HashMap<String, Long>();
        for (String line : readLines("/proc/meminfo")) {
            int c = line.indexOf(':');
            if (c <= 0) continue;
            String k = line.substring(0, c).trim();
            String v = line.substring(c + 1).trim();
            int sp = v.indexOf(' ');
            if (sp > 0) v = v.substring(0, sp);
            try { m.put(k, Long.parseLong(v)); } catch (Throwable ignored) {}
        }
        return m;
    }

    /** zram 디스크 크기(바이트) 합계. 읽을 수 없으면 -1. */
    static long zramDiskSize() {
        long total = -1;
        for (int i = 0; i < 4; i++) {
            long v = readLong("/sys/block/zram" + i + "/disksize");
            if (v > 0) total = (total < 0 ? 0 : total) + v;
        }
        return total;
    }

    /** /proc/swaps 에서 종류 파악 (zram / 파일). */
    static String swapKinds() {
        List<String> lines = readLines("/proc/swaps");
        boolean zram = false, file = false;
        for (int i = 1; i < lines.size(); i++) {
            String l = lines.get(i);
            if (l.contains("zram")) zram = true;
            else if (l.trim().length() > 0) file = true;
        }
        if (zram && file) return "zram + 스왑 파일";
        if (zram) return "zram (압축 메모리)";
        if (file) return "스왑 파일 (저장공간 사용)";
        return null;
    }

    /** 실제 커널 메모리 → 광고 용량(GB) 추정. */
    static int marketedGb(long totalBytes) {
        double gb = totalBytes / 1073741824.0;
        int[] sizes = {1, 2, 3, 4, 6, 8, 10, 12, 16, 18, 20, 24, 32};
        for (int s : sizes) if (gb <= s) return s;
        return (int) Math.ceil(gb);
    }

    // ---------- CPU ----------

    static int coreCount() {
        String s = readFirstLine("/sys/devices/system/cpu/possible");
        if (s != null) {
            try {
                int max = -1;
                for (String part : s.split(",")) {
                    String[] r = part.split("-");
                    int hi = Integer.parseInt(r[r.length - 1].trim());
                    if (hi > max) max = hi;
                }
                if (max >= 0) return max + 1;
            } catch (Throwable ignored) {}
        }
        return Runtime.getRuntime().availableProcessors();
    }

    /** kHz, 읽기 실패/오프라인이면 0 */
    static long curFreq(int cpu) {
        long v = readLong("/sys/devices/system/cpu/cpu" + cpu + "/cpufreq/scaling_cur_freq");
        return v < 0 ? 0 : v;
    }

    static long maxFreq(int cpu) {
        long v = readLong("/sys/devices/system/cpu/cpu" + cpu + "/cpufreq/cpuinfo_max_freq");
        if (v <= 0) v = readLong("/sys/devices/system/cpu/cpu" + cpu + "/cpufreq/scaling_max_freq");
        return v < 0 ? 0 : v;
    }

    static boolean online(int cpu) {
        if (cpu == 0) return true;
        String s = readFirstLine("/sys/devices/system/cpu/cpu" + cpu + "/online");
        return s == null || s.equals("1");
    }

    /** /proc/cpuinfo 의 코어별 CPU part → 코어 이름 */
    static Map<Integer, String> corePartNames() {
        Map<Integer, String> out = new HashMap<Integer, String>();
        int cur = -1;
        String impl = null;
        for (String line : readLines("/proc/cpuinfo")) {
            int c = line.indexOf(':');
            if (c <= 0) continue;
            String k = line.substring(0, c).trim().toLowerCase(Locale.US);
            String v = line.substring(c + 1).trim();
            if (k.equals("processor")) {
                try { cur = Integer.parseInt(v); } catch (Throwable t) { cur = -1; }
                impl = null;
            } else if (k.equals("cpu implementer")) {
                impl = v.toLowerCase(Locale.US);
            } else if (k.equals("cpu part") && cur >= 0) {
                String name = partName(impl, v.toLowerCase(Locale.US));
                if (name != null) out.put(cur, name);
            }
        }
        return out;
    }

    private static String partName(String impl, String part) {
        if (impl != null && impl.equals("0x51")) { // Qualcomm
            if (part.equals("0x001")) return "Oryon";
            if (part.equals("0x800") || part.equals("0x804")) return "Kryo Gold";
            if (part.equals("0x801") || part.equals("0x805")) return "Kryo Silver";
            if (part.equals("0x802")) return "Kryo Gold";
            if (part.equals("0x803")) return "Kryo Silver";
        }
        Map<String, String> m = ARM_PARTS;
        return m.get(part);
    }

    private static final Map<String, String> ARM_PARTS = new HashMap<String, String>();
    static {
        String[][] p = {
            {"0xd03", "Cortex-A53"}, {"0xd04", "Cortex-A35"}, {"0xd05", "Cortex-A55"},
            {"0xd07", "Cortex-A57"}, {"0xd08", "Cortex-A72"}, {"0xd09", "Cortex-A73"},
            {"0xd0a", "Cortex-A75"}, {"0xd0b", "Cortex-A76"}, {"0xd0d", "Cortex-A77"},
            {"0xd41", "Cortex-A78"}, {"0xd44", "Cortex-X1"}, {"0xd46", "Cortex-A510"},
            {"0xd47", "Cortex-A710"}, {"0xd48", "Cortex-X2"}, {"0xd4d", "Cortex-A715"},
            {"0xd4e", "Cortex-X3"}, {"0xd80", "Cortex-A520"}, {"0xd81", "Cortex-A720"},
            {"0xd82", "Cortex-X4"}, {"0xd84", "Cortex-A725"}, {"0xd85", "Cortex-X925"},
            {"0xd87", "Cortex-A725"}, {"0xd8e", "Cortex-A725"},
        };
        for (String[] e : p) ARM_PARTS.put(e[0], e[1]);
    }

    /** 클러스터 요약: "1× Cortex-X4 3.39GHz + 3× ..." (최대클럭 내림차순) */
    static List<String> clusterSummary(int cores) {
        Map<Integer, String> parts = corePartNames();
        LinkedHashMap<String, Integer> groups = new LinkedHashMap<String, Integer>();
        Map<String, Long> freqOf = new HashMap<String, Long>();
        for (int i = 0; i < cores; i++) {
            long mf = maxFreq(i);
            String name = parts.get(i);
            String key = (name == null ? "" : name) + "|" + mf;
            Integer n = groups.get(key);
            groups.put(key, n == null ? 1 : n + 1);
            freqOf.put(key, mf);
        }
        List<String> keyList = new ArrayList<String>(groups.keySet());
        // 클럭 높은 순
        for (int i = 0; i < keyList.size(); i++)
            for (int j = i + 1; j < keyList.size(); j++)
                if (freqOf.get(keyList.get(j)) > freqOf.get(keyList.get(i))) {
                    String t = keyList.get(i);
                    keyList.set(i, keyList.get(j));
                    keyList.set(j, t);
                }
        List<String> out = new ArrayList<String>();
        for (String k : keyList) {
            String name = k.substring(0, k.indexOf('|'));
            long mf = freqOf.get(k);
            StringBuilder sb = new StringBuilder();
            sb.append(groups.get(k)).append("× ");
            sb.append(name.length() > 0 ? name : "코어");
            if (mf > 0) sb.append(String.format(Locale.US, "  @ %.2f GHz", mf / 1e6));
            out.add(sb.toString());
        }
        return out;
    }

    // ---------- 칩셋 이름 ----------

    static final class Soc {
        String name;      // 사람이 읽는 이름 (예: Snapdragon 8 Gen 2)
        String vendor;    // 제조사 (Qualcomm, Samsung, MediaTek, Google...)
        String code;      // 원본 코드 (SM8550, s5e9925 ...)
    }

    static Soc soc() {
        Soc s = new Soc();
        String model = "", manu = "";
        if (Build.VERSION.SDK_INT >= 31) {
            model = nz(Build.SOC_MODEL);
            manu = nz(Build.SOC_MANUFACTURER);
        }
        if (model.length() == 0 || model.equalsIgnoreCase("unknown")) model = prop("ro.soc.model");
        if (manu.length() == 0 || manu.equalsIgnoreCase("unknown")) manu = prop("ro.soc.manufacturer");
        String platform = prop("ro.board.platform");
        String chipname = prop("ro.hardware.chipname");
        String hardware = nz(Build.HARDWARE);

        String[] candidates = {model, chipname, platform, hardware, Build.BOARD};
        String found = null;
        for (String c : candidates) {
            String n = lookup(c);
            if (n != null) { found = n; break; }
        }
        // /proc/cpuinfo 의 Hardware 줄 (구형 기기)
        if (found == null) {
            for (String line : readLines("/proc/cpuinfo")) {
                if (line.toLowerCase(Locale.US).startsWith("hardware")) {
                    int c = line.indexOf(':');
                    if (c > 0) {
                        String hw = line.substring(c + 1).trim();
                        String n = lookup(hw);
                        found = n != null ? n : hw;
                        break;
                    }
                }
            }
        }

        String code = model;
        if (code.length() == 0 || code.equalsIgnoreCase("unknown")) code = chipname;
        if (code.length() == 0) code = platform;
        if (code.length() == 0) code = hardware;
        s.code = code;
        s.name = found != null ? found : (code.length() > 0 ? code : "알 수 없음");
        s.vendor = vendorName(manu, s.name, code + " " + platform + " " + hardware);
        return s;
    }

    private static String nz(String s) { return s == null ? "" : s.trim(); }

    private static String vendorName(String manu, String name, String hints) {
        String m = manu.toLowerCase(Locale.US);
        String all = (m + " " + name + " " + hints).toLowerCase(Locale.US);
        if (m.contains("qti") || m.contains("qualcomm") || all.contains("snapdragon") || all.contains("qcom")) return "Qualcomm (퀄컴)";
        if (all.contains("tensor") || m.equals("google")) return "Google (구글)";
        if (m.contains("samsung") || all.contains("exynos")) return "Samsung (삼성)";
        if (m.contains("mediatek") || all.contains("dimensity") || all.contains("helio") || all.contains("mt6")) return "MediaTek (미디어텍)";
        if (all.contains("kirin") || m.contains("hisilicon")) return "HiSilicon (화웨이)";
        if (all.contains("unisoc") || all.contains("spreadtrum")) return "Unisoc";
        return manu.length() > 0 ? manu : "알 수 없음";
    }

    private static final Map<String, String> SOC = new HashMap<String, String>();
    static {
        String[][] t = {
            // Qualcomm (모델 코드)
            {"sm8850", "Snapdragon 8 Elite Gen 5"}, {"sm8750", "Snapdragon 8 Elite"},
            {"sm8735", "Snapdragon 8s Gen 4"}, {"sm8650", "Snapdragon 8 Gen 3"},
            {"sm8635", "Snapdragon 8s Gen 3"}, {"sm8550", "Snapdragon 8 Gen 2"},
            {"sm8475", "Snapdragon 8+ Gen 1"}, {"sm8450", "Snapdragon 8 Gen 1"},
            {"sm8350", "Snapdragon 888"}, {"sm8250", "Snapdragon 865"},
            {"sm8150", "Snapdragon 855"}, {"sdm845", "Snapdragon 845"},
            {"msm8998", "Snapdragon 835"}, {"msm8996", "Snapdragon 820/821"},
            {"sm7675", "Snapdragon 7+ Gen 3"}, {"sm7550", "Snapdragon 7 Gen 3"},
            {"sm7475", "Snapdragon 7+ Gen 2"}, {"sm7450", "Snapdragon 7 Gen 1"},
            {"sm7325", "Snapdragon 778G"}, {"sm7350", "Snapdragon 780G"},
            {"sm7250", "Snapdragon 765G"}, {"sm7225", "Snapdragon 750G"},
            {"sm7150", "Snapdragon 730"}, {"sm7125", "Snapdragon 720G"},
            {"sm6450", "Snapdragon 6 Gen 1"}, {"sm6375", "Snapdragon 695"},
            {"sm6225", "Snapdragon 680"}, {"sm6115", "Snapdragon 662"},
            {"sm4450", "Snapdragon 4 Gen 2"}, {"sm4375", "Snapdragon 4 Gen 1"},
            {"sm4350", "Snapdragon 480"}, {"sdm660", "Snapdragon 660"},
            {"sdm450", "Snapdragon 450"}, {"msm8953", "Snapdragon 625"},
            // Qualcomm (보드 코드명)
            {"canoe", "Snapdragon 8 Elite Gen 5"}, {"sun", "Snapdragon 8 Elite"},
            {"pineapple", "Snapdragon 8 Gen 3"}, {"cliffs", "Snapdragon 8s Gen 3"},
            {"kalama", "Snapdragon 8 Gen 2"}, {"taro", "Snapdragon 8 Gen 1 / 8+ Gen 1"},
            {"lahaina", "Snapdragon 888 / 778G"}, {"kona", "Snapdragon 865"},
            {"msmnile", "Snapdragon 855"}, {"sdm845", "Snapdragon 845"},
            {"crow", "Snapdragon 7 Gen 3"}, {"parrot", "Snapdragon 7s Gen 2 / 6 Gen 1"},
            {"lito", "Snapdragon 765G / 750G"}, {"holi", "Snapdragon 695 / 480"},
            {"bengal", "Snapdragon 680 / 662"}, {"trinket", "Snapdragon 665"},
            // Samsung Exynos
            {"s5e9955", "Exynos 2500"}, {"s5e9945", "Exynos 2400"},
            {"s5e9935", "Exynos 2300"}, {"s5e9925", "Exynos 2200"},
            {"s5e9840", "Exynos 2100"}, {"exynos2100", "Exynos 2100"},
            {"s5e8855", "Exynos 1580"}, {"s5e8845", "Exynos 1480"},
            {"s5e8835", "Exynos 1380"}, {"s5e8825", "Exynos 1280"},
            {"s5e8535", "Exynos 1330"}, {"s5e3830", "Exynos 850"},
            {"exynos990", "Exynos 990"}, {"exynos9825", "Exynos 9825"},
            {"exynos9820", "Exynos 9820"}, {"exynos9810", "Exynos 9810"},
            {"exynos9611", "Exynos 9611"}, {"exynos850", "Exynos 850"},
            {"exynos2200", "Exynos 2200"}, {"exynos2400", "Exynos 2400"},
            // Google Tensor
            {"gs101", "Google Tensor"}, {"gs201", "Google Tensor G2"},
            {"zuma", "Google Tensor G3"}, {"zumapro", "Google Tensor G4"},
            {"laguna", "Google Tensor G5"},
            // MediaTek
            {"mt6993", "Dimensity 9500"}, {"mt6991", "Dimensity 9400"},
            {"mt6989", "Dimensity 9300"}, {"mt6985", "Dimensity 9200"},
            {"mt6983", "Dimensity 9000"}, {"mt6899", "Dimensity 8400"},
            {"mt6897", "Dimensity 8300"}, {"mt6896", "Dimensity 8200"},
            {"mt6895", "Dimensity 8100"}, {"mt6893", "Dimensity 1200"},
            {"mt6891", "Dimensity 1100"}, {"mt6878", "Dimensity 7300"},
            {"mt6886", "Dimensity 7200"}, {"mt6877", "Dimensity 900/920"},
            {"mt6855", "Dimensity 7020/930"}, {"mt6853", "Dimensity 720"},
            {"mt6833", "Dimensity 700"}, {"mt6835", "Dimensity 6100+"},
            {"mt6789", "Helio G99"}, {"mt6785", "Helio G90/G95"},
            {"mt6781", "Helio G96"}, {"mt6769", "Helio G85/G88"},
            {"mt6768", "Helio G85/P65"}, {"mt6765", "Helio G35/P35"},
            {"mt6762", "Helio P22"},
        };
        for (String[] e : t) SOC.put(e[0], e[1]);
    }

    private static String lookup(String raw) {
        if (raw == null) return null;
        String k = raw.trim().toLowerCase(Locale.US);
        if (k.length() == 0 || k.equals("unknown")) return null;
        String v = SOC.get(k);
        if (v != null) return v;
        // "MT6989V/CZA" "SM8550-AB" 같은 접미사 제거
        String base = k.replaceAll("[^a-z0-9].*$", "");
        v = SOC.get(base);
        if (v != null) return v;
        if (k.startsWith("mt") && base.length() > 6) {
            v = SOC.get(base.substring(0, 6));
            if (v != null) return v;
        }
        if (k.contains("snapdragon") || k.contains("exynos") || k.contains("dimensity")
                || k.contains("tensor") || k.contains("helio") || k.contains("kirin")) return raw.trim();
        return null;
    }

    // ---------- GPU ----------

    /** 오프스크린 EGL 컨텍스트로 GPU 이름 얻기 (백그라운드 스레드에서 호출). */
    static String gpuRenderer() {
        EGLDisplay dpy = null;
        EGLContext ctx = null;
        EGLSurface surf = null;
        try {
            dpy = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
            int[] ver = new int[2];
            if (!EGL14.eglInitialize(dpy, ver, 0, ver, 1)) return null;
            int[] attrs = {
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
                EGL14.EGL_NONE
            };
            EGLConfig[] cfg = new EGLConfig[1];
            int[] n = new int[1];
            if (!EGL14.eglChooseConfig(dpy, attrs, 0, cfg, 0, 1, n, 0) || n[0] == 0) return null;
            ctx = EGL14.eglCreateContext(dpy, cfg[0], EGL14.EGL_NO_CONTEXT,
                    new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE}, 0);
            surf = EGL14.eglCreatePbufferSurface(dpy, cfg[0],
                    new int[]{EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE}, 0);
            EGL14.eglMakeCurrent(dpy, surf, surf, ctx);
            String r = GLES20.glGetString(GLES20.GL_RENDERER);
            String v = GLES20.glGetString(GLES20.GL_VENDOR);
            if (r == null) return null;
            return (v != null && !r.toLowerCase(Locale.US).contains(v.toLowerCase(Locale.US).split(" ")[0]))
                    ? r + " (" + v + ")" : r;
        } catch (Throwable t) {
            return null;
        } finally {
            try {
                if (dpy != null) {
                    EGL14.eglMakeCurrent(dpy, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
                    if (surf != null) EGL14.eglDestroySurface(dpy, surf);
                    if (ctx != null) EGL14.eglDestroyContext(dpy, ctx);
                    EGL14.eglTerminate(dpy);
                }
            } catch (Throwable ignored) {}
        }
    }

    static boolean exists(String path) { return new File(path).exists(); }
}
