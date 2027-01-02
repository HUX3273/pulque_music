package com.qiyin.music;

import android.app.Activity;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.ContentObserver;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.BitmapFactory;
import android.media.MediaMetadataRetriever;
import android.media.MediaScannerConnection;
import android.media.audiofx.BassBoost;
import android.media.audiofx.Equalizer;
import android.media.audiofx.PresetReverb;
import android.media.audiofx.Virtualizer;
import android.net.Uri;
import android.util.Base64;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;

@CapacitorPlugin(name = "PulqueNative")
public class PulqueNativePlugin extends Plugin {

    private static final String UA =
            "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    private static final String MUSIC_SUBDIR = "PQ音乐";
    private PlaybackService.ActionListener actionListener;
    private static volatile PulqueNativePlugin pluginRef;

    // 本地曲库增量监听：MediaStore ContentObserver + 轻量签名对账，只完整解析新增/变更的行。
    private final Handler audioChangeHandler = new Handler(Looper.getMainLooper());
    private final Object audioStateLock = new Object();
    private final Object audioSyncLock = new Object();
    private final Map<Long, String> audioKnownPaths = new HashMap<>();
    private final Map<Long, String> audioSignatures = new HashMap<>();
    private final List<String> audioWatchPrefixes = new ArrayList<>();
    private ContentObserver audioObserver;
    private boolean audioObserverRegistered = false;
    private volatile ExecutorService audioSyncExecutor = Executors.newSingleThreadExecutor();
    private boolean audioDiffRequested = false;
    private boolean audioDiffRunning = false;
    private final Runnable audioChangeFlush = new Runnable() {
        @Override
        public void run() {
            triggerAudioDiffAsync();
        }
    };

    // 应用内直连下载器：系统 DownloadManager 在某些网络/VPN/勿扰环境下会长期停在 STATUS_PENDING（190），
    // 前端就会一直显示“排队中”。这里改用 OkHttp 流式下载，进度和失败原因完全由应用掌控。
    private static final ConcurrentHashMap<Long, DirectDownload> directDownloads = new ConcurrentHashMap<>();
    private static final ExecutorService downloadExecutor = Executors.newCachedThreadPool();
    /** 云端哈希/上传/下载独立线程池：避免长时间占用 Capacitor 单插件线程阻塞其它原生桥调用 */
    private static final ExecutorService cloudTransferExecutor = Executors.newFixedThreadPool(3);
    private static final ConcurrentHashMap<String, okhttp3.Call> cloudUploadCalls = new ConcurrentHashMap<>();
    private static final String TRANSFER_CHANNEL_ID = "qiyin_transfers";
    private static final int CLOUD_UPLOAD_NOTIFICATION_ID = 4301;
    private static final AtomicLong directIdGen = new AtomicLong(-1);
    private static final OkHttpClient downloadHttpClient = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .followRedirects(true)
            .followSslRedirects(true)
            .build();

    private static class DirectDownload {
        final long id;
        final String url;
        final String fileName;
        final Map<String, String> headers;
        volatile String status = "pending";
        volatile long received = 0;
        volatile long total = -1;
        volatile int reason = 0;
        volatile String error = "";
        volatile boolean cancelled = false;
        volatile String localPath = "";
        volatile String localUri = "";
        volatile okhttp3.Call httpCall;
        final String privatePath;

        DirectDownload(long id, String url, String fileName, Map<String, String> headers, String privatePath) {
            this.id = id;
            this.url = url;
            this.fileName = fileName;
            this.headers = headers == null ? new HashMap<>() : headers;
            this.privatePath = privatePath;
        }
    }

    public static void emitDesktopLyricVisible(final boolean visible) {
        emitEvent("desktopLyricVisible", visible, 0f, 0f, null);
    }

    /**
     * 从原生服务向 WebView 注入一段脚本（主线程执行）。
     * 锁屏/长时间后台后 Chromium 会把页面定时器节流到分钟级，播放保活心跳改由原生驱动，
     * 即使 JS setInterval 被冻结也能按时唤醒页面做进度同步与断流自愈。
     */
    public static void evaluateGlobal(final String script) {
        final PulqueNativePlugin plugin = pluginRef;
        if (plugin == null) return;
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    if (plugin.getBridge() != null && plugin.getBridge().getWebView() != null) {
                        plugin.getBridge().getWebView().evaluateJavascript(script, null);
                    }
                } catch (Exception ignored) {
                }
            }
        });
    }

    public static void emitDesktopLyricLocked(final boolean locked) {
        emitEvent("desktopLyricLocked", locked, 0f, 0f, null);
    }

    public static void emitDesktopLyricSettings(final boolean showTranslation, final float fontSize) {
        emitEvent("desktopLyricSettings", showTranslation, fontSize, 0f, null);
    }

    private static void emitEvent(final String event, final boolean boolVal, final float numVal, final float extra, final Object ignored) {
        final PulqueNativePlugin plugin = pluginRef;
        if (plugin == null) return;
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    JSObject data = new JSObject();
                    if ("desktopLyricVisible".equals(event)) {
                        data.put("visible", boolVal);
                    } else if ("desktopLyricLocked".equals(event)) {
                        data.put("locked", boolVal);
                    } else if ("desktopLyricSettings".equals(event)) {
                        data.put("showTranslation", boolVal);
                        data.put("fontSize", numVal);
                    }
                    plugin.notifyListeners(event, data);
                } catch (Exception ignored) {
                }
            }
        });
    }

    private void ensureTransferChannel(NotificationManager nm) {
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(TRANSFER_CHANNEL_ID) == null) {
            NotificationChannel channel = new NotificationChannel(
                    TRANSFER_CHANNEL_ID,
                    "上传与下载进度",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("云端曲库上传与本地音乐下载进度");
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
    }

    private void postTransferNotification(
            int id,
            String title,
            String text,
            int progressPercent,
            boolean indeterminate,
            boolean ongoing
    ) {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            ensureTransferChannel(nm);
            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent content = PendingIntent.getActivity(ctx, id, open, flags);
            Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(ctx, TRANSFER_CHANNEL_ID)
                    : new Notification.Builder(ctx);
            builder.setSmallIcon(R.drawable.ic_stat_music)
                    .setContentTitle(title == null ? "" : title)
                    .setContentText(text == null ? "" : text)
                    .setContentIntent(content)
                    .setOngoing(ongoing)
                    .setOnlyAlertOnce(true)
                    .setAutoCancel(!ongoing)
                    .setShowWhen(false)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setCategory(Notification.CATEGORY_PROGRESS);
            if (indeterminate) {
                builder.setProgress(0, 0, true);
            } else if (progressPercent >= 0) {
                builder.setProgress(100, Math.max(0, Math.min(100, progressPercent)), false);
            }
            nm.notify(id, builder.build());
        } catch (Exception ignored) {
        }
    }

    private void cancelTransferNotification(int id) {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(id);
        } catch (Exception ignored) {
        }
    }

    private static int directDownloadNotificationId(long id) {
        return 4500 + (int) (Math.abs(id) % 400);
    }

    private static void emitCloudUploadProgress(final String requestId, final long uploaded, final long total) {
        if (requestId == null || requestId.isEmpty()) return;
        final PulqueNativePlugin plugin = pluginRef;
        if (plugin == null) return;
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    JSObject data = new JSObject();
                    data.put("requestId", requestId);
                    data.put("uploadedBytes", uploaded);
                    data.put("totalBytes", total);
                    plugin.notifyListeners("cloudUploadProgress", data);
                } catch (Exception ignored) {
                }
            }
        });
    }

    @PluginMethod
    public void updateTransferNotification(PluginCall call) {
        try {
            int id = call.getInt("id", CLOUD_UPLOAD_NOTIFICATION_ID);
            String title = call.getString("title", "");
            String text = call.getString("text", "");
            Double progressObj = call.getDouble("progress", -1.0);
            int progress = progressObj == null ? -1 : (int) Math.round(progressObj);
            boolean indeterminate = Boolean.TRUE.equals(call.getBoolean("indeterminate", false));
            boolean ongoing = !Boolean.FALSE.equals(call.getBoolean("ongoing", true));
            postTransferNotification(id, title, text, progress, indeterminate, ongoing);
            call.resolve();
        } catch (Exception e) {
            call.reject("更新传输通知失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void clearTransferNotification(PluginCall call) {
        try {
            int id = call.getInt("id", CLOUD_UPLOAD_NOTIFICATION_ID);
            cancelTransferNotification(id);
            call.resolve();
        } catch (Exception e) {
            call.reject("清除传输通知失败：" + e.getMessage());
        }
    }

    @Override
    public void load() {
        pluginRef = this;
        // 播放服务与插件同进程：直接回调插件，不再依赖容易在后台/重建时丢失的广播接收器。
        actionListener = new PlaybackService.ActionListener() {
            @Override
            public void onPlaybackAction(final String action, final long position, final long id) {
                new Handler(Looper.getMainLooper()).post(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            JSObject data = new JSObject();
                            data.put("action", action);
                            data.put("id", id);
                            if (position >= 0) data.put("position", position);
                            notifyListeners("playbackAction", data);
                        } catch (Exception ignored) {
                        }
                    }
                });
            }
        };
        PlaybackService.setActionListener(actionListener);
        if (audioSyncExecutor == null || audioSyncExecutor.isShutdown()) {
            audioSyncExecutor = Executors.newSingleThreadExecutor();
        }
        registerAudioObserver();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        // 回到前台/解锁后补发未确认的通知栏控制指令
        PlaybackService.flushPendingActions();
        Context ctx = getContext();
        if (ctx != null) {
            // 用户可能刚在系统设置里授予“显示在其他应用上层”权限，自动恢复桌面歌词开启意图
            PlaybackService.onAppResumedWithOverlayPermission(ctx);
            // 同步可能是通知栏/悬浮窗工具栏在后台修改的桌面歌词状态
            emitDesktopLyricVisible(PlaybackService.lyricState.visible);
            emitDesktopLyricLocked(PlaybackService.lyricState.locked);
            emitDesktopLyricSettings(PlaybackService.lyricState.showTranslation, PlaybackService.lyricState.fontSize);
        }
    }

    @Override
    protected void handleOnDestroy() {
        PlaybackService.clearActionListener(actionListener);
        actionListener = null;
        try {
            if (audioObserverRegistered && audioObserver != null && getContext() != null) {
                getContext().getContentResolver().unregisterContentObserver(audioObserver);
            }
        } catch (Exception ignored) {
        }
        audioObserverRegistered = false;
        audioObserver = null;
        audioChangeHandler.removeCallbacks(audioChangeFlush);
        synchronized (audioSyncLock) {
            audioDiffRequested = false;
            audioDiffRunning = false;
        }
        if (audioSyncExecutor != null) {
            audioSyncExecutor.shutdownNow();
            audioSyncExecutor = null;
        }
        if (pluginRef == this) pluginRef = null;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void notifyForegroundReady(PluginCall call) {
        try {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).onForegroundContentReady();
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void hasDesktopLyricPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", PlaybackService.canDrawOverlays(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestDesktopLyricPermission(PluginCall call) {
        Context ctx = getContext();
        boolean granted = PlaybackService.canDrawOverlays(ctx);
        if (!granted && ctx != null) {
            PlaybackService.requestLyricPermissionPending(ctx);
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception ignored) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void getDesktopLyricState(PluginCall call) {
        PlaybackService.ensureLyricStateLoaded(getContext());
        PlaybackService.LyricState s = PlaybackService.lyricState;
        JSObject ret = new JSObject();
        synchronized (s) {
            ret.put("visible", s.visible);
            ret.put("locked", s.locked);
            ret.put("playing", s.playing);
            ret.put("showTranslation", s.showTranslation);
            ret.put("fontSize", s.fontSize);
            ret.put("opacity", s.opacity);
            ret.put("color", s.color);
            ret.put("granted", PlaybackService.canDrawOverlays(getContext()));
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void updateDesktopLyric(PluginCall call) {
        Context ctx = getContext();
        PlaybackService.ensureLyricStateLoaded(ctx);
        PlaybackService.LyricState s = PlaybackService.lyricState;
        boolean persist = false;
        boolean systemUiChanged = false;
        synchronized (s) {
            Boolean visible = call.getBoolean("visible");
            if (visible != null && s.visible != visible) {
                s.visible = visible;
                persist = true;
                systemUiChanged = true;
            }
            Boolean locked = call.getBoolean("locked");
            if (locked != null && s.locked != locked) {
                s.locked = locked;
                persist = true;
                systemUiChanged = true;
            }
            Boolean playing = call.getBoolean("playing");
            if (playing != null) s.playing = playing;
            Boolean showTrans = call.getBoolean("showTranslation");
            if (showTrans != null && s.showTranslation != showTrans) {
                s.showTranslation = showTrans;
                persist = true;
                systemUiChanged = true;
            }
            Boolean hasKaraoke = call.getBoolean("hasKaraoke");
            if (hasKaraoke != null) s.hasKaraoke = hasKaraoke;
            String current = call.getString("current");
            if (current != null) s.current = current;
            String next = call.getString("next");
            if (next != null) s.next = next;
            String translation = call.getString("translation");
            if (translation != null) s.translation = translation;
            String color = call.getString("color");
            if (color != null && !color.equals(s.color)) {
                s.color = color;
                persist = true;
            }
            Double fontSize = call.getDouble("fontSize");
            if (fontSize != null) {
                float fs = Math.max(24f, Math.min(48f, fontSize.floatValue()));
                if (Math.abs(fs - s.fontSize) > 0.01f) {
                    s.fontSize = fs;
                    persist = true;
                    systemUiChanged = true;
                }
            }
            Double opacity = call.getDouble("opacity");
            if (opacity != null) {
                float op = Math.max(0.45f, Math.min(1f, opacity.floatValue()));
                if (Math.abs(op - s.opacity) > 0.005f) {
                    s.opacity = op;
                    persist = true;
                }
            }
            Double progress = call.getDouble("progress");
            if (progress != null) s.progress = Math.max(0f, Math.min(1f, progress.floatValue()));
            Integer lineDuration = call.getInt("lineDurationMs");
            if (lineDuration != null) s.lineDurationMs = Math.max(0, lineDuration);
            String progressKey = call.getString("progressKey");
            if (progressKey != null) s.progressKey = progressKey;
        }
        // 高频进度同步不写盘、不刷新通知栏，避免每帧 SharedPreferences 写入和通知重建造成卡顿/闪烁
        if (persist) PlaybackService.persistLyricState(ctx);
        PlaybackService.applyLyricState(ctx, false);
        if (systemUiChanged) PlaybackService.refreshLyricSystemUi(ctx);
        call.resolve();
    }

    @PluginMethod
    public void setDesktopLyricVisible(PluginCall call) {
        Context ctx = getContext();
        PlaybackService.ensureLyricStateLoaded(ctx);
        Boolean visibleObj = call.getBoolean("visible");
        boolean visible = visibleObj != null && visibleObj;
        if (visible && !PlaybackService.canDrawOverlays(ctx)) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            call.resolve(ret);
            return;
        }
        synchronized (PlaybackService.lyricState) {
            PlaybackService.lyricState.visible = visible;
            // 关闭桌面歌词时自动解除锁定，避免下次开启后仍处于点击穿透、无法操作的状态
            if (!visible) PlaybackService.lyricState.locked = false;
        }
        PlaybackService.persistLyricState(ctx);
        PlaybackService.applyLyricState(ctx, false);
        PlaybackService.refreshLyricSystemUi(ctx);
        emitDesktopLyricVisible(visible);
        if (!visible) emitDesktopLyricLocked(false);
        JSObject ret = new JSObject();
        ret.put("granted", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setDesktopLyricLocked(PluginCall call) {
        Context ctx = getContext();
        PlaybackService.ensureLyricStateLoaded(ctx);
        Boolean lockedObj = call.getBoolean("locked");
        boolean locked = lockedObj != null && lockedObj;
        synchronized (PlaybackService.lyricState) {
            PlaybackService.lyricState.locked = locked;
        }
        PlaybackService.persistLyricState(ctx);
        PlaybackService.applyLyricState(ctx, false);
        PlaybackService.refreshLyricSystemUi(ctx);
        emitDesktopLyricLocked(locked);
        call.resolve();
    }

    @PluginMethod
    public void getPendingPlaybackActions(PluginCall call) {
        try {
            JSArray arr = new JSArray();
            for (PlaybackService.PendingAction pa : PlaybackService.getPendingActions()) {
                JSObject o = new JSObject();
                o.put("id", pa.id);
                o.put("action", pa.action);
                if (pa.position >= 0) o.put("position", pa.position);
                arr.put(o);
            }
            JSObject ret = new JSObject();
            ret.put("actions", arr);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取待处理播放指令失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void ackPlaybackAction(PluginCall call) {
        try {
            Double id = call.getDouble("id");
            if (id != null) PlaybackService.acknowledgeAction(id.longValue());
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    private String sanitizeFileName(String input) {
        String name = input == null ? "未知歌曲" : input;
        name = name.replaceAll("[<>:\"/\\\\|?*\\u0000-\\u001f]", " ").replaceAll("\\s+", " ").trim();
        name = name.replaceAll("[. ]+$", "");
        if (name.isEmpty()) name = "未知歌曲";
        if (name.length() > 100) name = name.substring(0, 100).trim();
        return name;
    }

    private boolean isAudioFileName(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase();
        return lower.endsWith(".mp3") || lower.endsWith(".flac") || lower.endsWith(".m4a") || lower.endsWith(".aac")
                || lower.endsWith(".ogg") || lower.endsWith(".opus") || lower.endsWith(".wav") || lower.endsWith(".ape");
    }

    /**
     * 兼容旧版本下载目录：历史版本曾把歌曲保存到 Music/谱雀音乐、Music/栖音音乐。
     * 统一选择当前真正存放歌曲的子目录（以最近一次下载的文件为准），避免下载与“打开目录”各指向不同文件夹。
     */
    private File resolveMusicDir() {
        File root = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC);
        File current = new File(root, MUSIC_SUBDIR);
        String[] known = new String[]{ MUSIC_SUBDIR, "谱雀音乐", "栖音音乐" };
        File best = null;
        long bestTime = -1;
        for (String name : known) {
            File dir = new File(root, name);
            if (!dir.isDirectory()) continue;
            File[] files = dir.listFiles();
            if (files == null) continue;
            int count = 0;
            long latest = 0;
            for (File f : files) {
                if (f.isFile() && isAudioFileName(f.getName())) {
                    count++;
                    if (f.lastModified() > latest) latest = f.lastModified();
                }
            }
            if (count > 0 && latest > bestTime) {
                best = dir;
                bestTime = latest;
            }
        }
        if (best != null) return best;
        if (!current.exists()) current.mkdirs();
        return current;
    }

    private String uniqueFileName(String fileName) {
        File dir = resolveMusicDir();
        if (!dir.exists()) dir.mkdirs();
        File candidate = new File(dir, fileName);
        if (!candidate.exists()) return fileName;
        int dot = fileName.lastIndexOf('.');
        String base = dot > 0 ? fileName.substring(0, dot) : fileName;
        String ext = dot > 0 ? fileName.substring(dot) : "";
        int n = 2;
        while (candidate.exists()) {
            candidate = new File(dir, base + " (" + n + ")" + ext);
            n++;
        }
        return candidate.getName();
    }

    @PluginMethod
    public void enqueueDownload(PluginCall call) {
        try {
            String url = call.getString("url");
            String fileName = sanitizeFileName(call.getString("fileName", "audio.mp3"));
            if (url == null || url.isEmpty()) {
                call.reject("下载地址为空");
                return;
            }
            Map<String, String> headers = new HashMap<>();
            JSObject headerObj = call.getObject("headers");
            if (headerObj != null) {
                Iterator<String> keys = headerObj.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headerObj.getString(key);
                    if (key != null && value != null) headers.put(key, value);
                }
            }
            File baseDir = getContext().getExternalFilesDir(Environment.DIRECTORY_MUSIC);
            if (baseDir == null) baseDir = new File(getContext().getFilesDir(), "music");
            File privateDir = new File(baseDir, "pq-downloads");
            if (!privateDir.exists()) privateDir.mkdirs();
            long id = directIdGen.getAndDecrement();
            File privateFile = new File(privateDir, Math.abs(id) + "_" + fileName);
            DirectDownload d = new DirectDownload(id, url, fileName, headers, privateFile.getAbsolutePath());
            directDownloads.put(id, d);
            downloadExecutor.execute(() -> runDirectDownload(d));
            JSObject ret = new JSObject();
            ret.put("id", id);
            ret.put("fileName", fileName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("创建下载任务失败：" + e.getMessage());
        }
    }

    private void runDirectDownload(final DirectDownload d) {
        File tmp = new File(d.privatePath + ".part");
        okhttp3.Response response = null;
        final int notificationId = directDownloadNotificationId(d.id);
        try {
            d.status = "running";
            postTransferNotification(notificationId, "正在下载音乐", d.fileName, 0, true, true);
            Request.Builder rb = new Request.Builder()
                    .url(d.url)
                    .header("User-Agent", UA)
                    .header("Accept", "*/*");
            for (Map.Entry<String, String> entry : d.headers.entrySet()) {
                if (entry.getKey() != null && entry.getValue() != null) {
                    rb.header(entry.getKey(), entry.getValue());
                }
            }
            okhttp3.Call httpCall = downloadHttpClient.newCall(rb.build());
            d.httpCall = httpCall;
            if (d.cancelled) throw new java.io.IOException("cancelled");
            response = httpCall.execute();
            if (!response.isSuccessful()) {
                throw new java.io.IOException("HTTP " + response.code());
            }
            if (response.body() == null) throw new java.io.IOException("响应内容为空");
            long contentLength = response.body().contentLength();
            if (contentLength > 0) d.total = contentLength;
            java.io.InputStream input = response.body().byteStream();
            FileOutputStream output = new FileOutputStream(tmp);
            byte[] buffer = new byte[65536];
            long received = 0;
            long lastNotifyAt = 0L;
            int n;
            while ((n = input.read(buffer)) != -1) {
                if (d.cancelled) throw new java.io.IOException("cancelled");
                output.write(buffer, 0, n);
                received += n;
                d.received = received;
                long now = System.currentTimeMillis();
                if (now - lastNotifyAt >= 400L) {
                    lastNotifyAt = now;
                    int pct = d.total > 0 ? (int) Math.min(99L, (received * 100L) / d.total) : -1;
                    postTransferNotification(notificationId, "正在下载音乐", d.fileName, pct, d.total <= 0, true);
                }
            }
            output.flush();
            output.close();
            input.close();
            if (d.cancelled) throw new java.io.IOException("cancelled");
            if (received <= 0) throw new java.io.IOException("下载内容为空");
            File target = new File(d.privatePath);
            if (target.exists()) target.delete();
            if (!tmp.renameTo(target)) {
                // 个别文件系统不支持 rename，退回复制
                java.io.FileInputStream in2 = new java.io.FileInputStream(tmp);
                FileOutputStream out2 = new FileOutputStream(target);
                byte[] b2 = new byte[65536];
                int r2;
                while ((r2 = in2.read(b2)) != -1) out2.write(b2, 0, r2);
                in2.close();
                out2.close();
                tmp.delete();
            }
            d.received = received;
            d.total = received;
            d.localPath = target.getAbsolutePath();
            d.localUri = Uri.fromFile(target).toString();
            d.status = "successful";
            postTransferNotification(notificationId, "音乐下载完成", d.fileName, 100, false, false);
        } catch (Exception e) {
            try { if (response != null) response.close(); } catch (Exception ignored) {}
            try { tmp.delete(); } catch (Exception ignored) {}
            if (d.cancelled) {
                d.status = "failed";
                d.reason = 1001;
                d.error = "已取消";
                cancelTransferNotification(notificationId);
            } else {
                d.status = "failed";
                // 1004 属于前端定义的可换新地址重试的原因码
                d.reason = 1004;
                d.error = e.getMessage() == null ? "下载失败" : e.getMessage();
                postTransferNotification(notificationId, "音乐下载失败", d.fileName + " · " + d.error, -1, false, false);
            }
        } finally {
            try { if (response != null) response.close(); } catch (Exception ignored) {}
        }
    }

    @PluginMethod
    public void queryDownloads(PluginCall call) {
        JSArray items = new JSArray();
        Cursor cursor = null;
        try {
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            DownloadManager.Query query = new DownloadManager.Query();
            query.setFilterByStatus(
                    DownloadManager.STATUS_PENDING
                            | DownloadManager.STATUS_RUNNING
                            | DownloadManager.STATUS_PAUSED
                            | DownloadManager.STATUS_SUCCESSFUL
                            | DownloadManager.STATUS_FAILED
            );
            cursor = dm.query(query);
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    JSObject item = new JSObject();
                    long id = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_ID));
                    int statusCode = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                    long received = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                    long total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                    int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                    String localUri = cursor.getString(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_LOCAL_URI));
                    String localPath = "";
                    if (localUri != null && localUri.startsWith("file://")) {
                        try {
                            localPath = Uri.parse(localUri).getPath();
                        } catch (Exception ignored) {
                        }
                    }
                    String status;
                    switch (statusCode) {
                        case DownloadManager.STATUS_PENDING:
                            status = "pending";
                            break;
                        case DownloadManager.STATUS_RUNNING:
                            status = "running";
                            break;
                        case DownloadManager.STATUS_PAUSED:
                            status = "paused";
                            break;
                        case DownloadManager.STATUS_SUCCESSFUL:
                            status = "successful";
                            break;
                        case DownloadManager.STATUS_FAILED:
                            status = "failed";
                            break;
                        default:
                            status = "unknown";
                    }
                    double progress = total > 0 ? Math.min(100.0, (received * 100.0) / total) : 0;
                    item.put("id", id);
                    item.put("status", status);
                    item.put("progress", progress);
                    item.put("receivedBytes", received);
                    item.put("totalBytes", total);
                    item.put("reason", reason);
                    if (localUri != null) item.put("localUri", localUri);
                    if (localPath != null && !localPath.isEmpty()) item.put("localPath", localPath);
                    items.put(item);
                }
            }
            for (DirectDownload d : directDownloads.values()) {
                JSObject item = new JSObject();
                item.put("id", d.id);
                item.put("status", d.status);
                double progress = d.total > 0 ? Math.min(100.0, (d.received * 100.0) / d.total) : 0;
                item.put("progress", progress);
                item.put("receivedBytes", d.received);
                item.put("totalBytes", d.total);
                item.put("reason", d.reason);
                if (d.localUri != null && !d.localUri.isEmpty()) item.put("localUri", d.localUri);
                if (d.localPath != null && !d.localPath.isEmpty()) item.put("localPath", d.localPath);
                if (d.error != null && !d.error.isEmpty()) item.put("error", d.error);
                items.put(item);
            }
            JSObject ret = new JSObject();
            ret.put("items", items);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("查询下载任务失败：" + e.getMessage());
        } finally {
            if (cursor != null) cursor.close();
        }
    }

    @PluginMethod
    public void removeDownload(PluginCall call) {
        try {
            // 注意：Capacitor 的 call.getLong() 只接受 Long，而 JSON 里的负数小整数会被解析成 Integer，
            // 直接 getLong 会返回 null，导致取消/移除应用内直连下载时静默失效（文件继续下载）。
            Object rawId = call.getData().opt("id");
            if (rawId instanceof Number) {
                long id = ((Number) rawId).longValue();
                if (id < 0) {
                    DirectDownload d = directDownloads.get(id);
                    if (d != null) {
                        d.cancelled = true;
                        cancelTransferNotification(directDownloadNotificationId(id));
                        try {
                            if (d.httpCall != null) d.httpCall.cancel();
                        } catch (Exception ignored) {
                        }
                        try {
                            new File(d.privatePath + ".part").delete();
                            new File(d.privatePath).delete();
                        } catch (Exception ignored) {
                        }
                    }
                } else {
                    DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
                    dm.remove(id);
                }
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("移除下载任务失败：" + e.getMessage());
        }
    }

    private static String mimeFromFileName(String name) {
        String lower = name == null ? "" : name.toLowerCase();
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".m4a") || lower.endsWith(".aac") || lower.endsWith(".mp4")) return "audio/mp4";
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".wav")) return "audio/wav";
        return "audio/mpeg";
    }

    private String uniqueMediaDisplayName(ContentResolver resolver, String relativePath, String fileName) {
        int dot = fileName.lastIndexOf('.');
        String base = dot > 0 ? fileName.substring(0, dot) : fileName;
        String ext = dot > 0 ? fileName.substring(dot) : "";
        String candidate = fileName;
        Uri collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        for (int n = 2; n < 1000; n++) {
            boolean exists = false;
            Cursor c = null;
            try {
                c = resolver.query(
                        collection,
                        new String[]{MediaStore.MediaColumns._ID},
                        MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + "=?",
                        new String[]{relativePath, candidate},
                        null
                );
                exists = c != null && c.moveToFirst();
            } catch (Exception ignored) {
                exists = false;
            } finally {
                if (c != null) c.close();
            }
            if (!exists) return candidate;
            candidate = base + " (" + n + ")" + ext;
        }
        return base + " (" + System.currentTimeMillis() + ")" + ext;
    }

    /**
     * 把应用私有目录中已下载并写好标签的音频发布到公共音乐目录（MediaStore），
     * Android 10+ 无需所有文件访问权限。如果源文件本身已在公共目录，则只返回原路径。
     */
    @PluginMethod
    public void publishDownloadedFile(PluginCall call) {
        FileInputStream in = null;
        OutputStream out = null;
        try {
            String path = call.getString("path");
            String fileName = sanitizeFileName(call.getString("fileName", "audio.mp3"));
            if (path == null || path.isEmpty()) {
                call.reject("文件路径为空");
                return;
            }
            File src = new File(path);
            if (!src.exists() || !src.isFile()) {
                call.reject("下载文件不存在");
                return;
            }
            File publicDir = resolveMusicDir();
            String publicRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC).getAbsolutePath();
            JSObject ret = new JSObject();
            if (src.getAbsolutePath().startsWith(publicRoot + File.separator)) {
                // 旧版 DownloadManager 直接下载到公共目录的文件
                ret.put("path", src.getAbsolutePath());
                ret.put("uri", Uri.fromFile(src).toString());
                ret.put("fileName", src.getName());
                call.resolve(ret);
                return;
            }
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver resolver = getContext().getContentResolver();
                String relativePath = Environment.DIRECTORY_MUSIC + "/" + publicDir.getName() + "/";
                String displayName = uniqueMediaDisplayName(resolver, relativePath, fileName);
                String mime = mimeFromFileName(displayName);
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                Uri uri = resolver.insert(collection, values);
                if (uri == null) throw new java.io.IOException("无法创建媒体库文件");
                in = new FileInputStream(src);
                out = resolver.openOutputStream(uri);
                if (out == null) throw new java.io.IOException("无法写入媒体库文件");
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                out.flush();
                out.close();
                out = null;
                in.close();
                in = null;
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, done, null, null);
                String actualName = displayName;
                Cursor c = null;
                try {
                    c = resolver.query(uri, new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null);
                    if (c != null && c.moveToFirst()) {
                        String v = c.getString(0);
                        if (v != null && !v.isEmpty()) actualName = v;
                    }
                } catch (Exception ignored) {
                } finally {
                    if (c != null) c.close();
                }
                String finalPath = new File(publicDir, actualName).getAbsolutePath();
                try { src.delete(); } catch (Exception ignored) {}
                ret.put("path", finalPath);
                ret.put("uri", uri.toString());
                ret.put("fileName", actualName);
                call.resolve(ret);
                return;
            }
            // Android 9 及以下直接复制到公共目录
            if (!publicDir.exists()) publicDir.mkdirs();
            String unique = uniqueFileName(fileName);
            File dest = new File(publicDir, unique);
            in = new FileInputStream(src);
            out = new FileOutputStream(dest);
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            out.flush();
            out.close();
            out = null;
            in.close();
            in = null;
            try { src.delete(); } catch (Exception ignored) {}
            MediaScannerConnection.scanFile(getContext(), new String[]{dest.getAbsolutePath()}, new String[]{mimeFromFileName(unique)}, null);
            ret.put("path", dest.getAbsolutePath());
            ret.put("uri", Uri.fromFile(dest).toString());
            ret.put("fileName", unique);
            call.resolve(ret);
        } catch (Exception e) {
            try { if (in != null) in.close(); } catch (Exception ignored) {}
            try { if (out != null) out.close(); } catch (Exception ignored) {}
            call.reject("发布下载文件失败：" + e.getMessage());
        }
    }

    private Uri uriForFile(String path) {
        File file = new File(path);
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
    }

    @PluginMethod
    public void openDownloadedFile(PluginCall call) {
        try {
            String uriStr = call.getString("uri");
            String path = call.getString("path");
            String mime = call.getString("mime");
            Uri uri;
            if (uriStr != null && (uriStr.startsWith("content://") || uriStr.startsWith("file://"))) {
                uri = Uri.parse(uriStr);
                if (uriStr.startsWith("file://")) {
                    String p = uri.getPath();
                    if (p != null) uri = uriForFile(p);
                }
            } else if (path != null && !path.isEmpty()) {
                uri = uriForFile(path);
            } else {
                call.reject("文件不存在");
                return;
            }
            if (mime == null || mime.isEmpty()) mime = "audio/*";
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("打开文件失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void openFolder(PluginCall call) {
        try {
            // 始终打开真实存放下载歌曲的目录（兼容旧版目录名），不直接信任前端传入的固定路径。
            File target = resolveMusicDir();
            String docId = Environment.DIRECTORY_MUSIC + "/" + target.getName();
            Uri uri = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:" + docId);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, DocumentsContract.Document.MIME_TYPE_DIR);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("打开目录失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void fileExists(PluginCall call) {
        String path = call.getString("path");
        JSObject ret = new JSObject();
        ret.put("exists", path != null && new File(path).exists());
        call.resolve(ret);
    }

    @PluginMethod
    public void hasAllFilesAccess(PluginCall call) {
        JSObject ret = new JSObject();
        boolean granted = Build.VERSION.SDK_INT < 30 || Environment.isExternalStorageManager();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                call.resolve();
            } catch (Exception e2) {
                call.reject("无法打开权限设置：" + e2.getMessage());
            }
        }
    }

    private boolean deleteSiblingLyric(String path) {
        try {
            int dot = path.lastIndexOf('.');
            if (dot <= path.lastIndexOf('/')) return false;
            String base = path.substring(0, dot);
            boolean any = false;
            for (String ext : new String[]{".lrc", ".LRC"}) {
                File lrc = new File(base + ext);
                if (lrc.exists() && lrc.delete()) any = true;
            }
            return any;
        } catch (Exception ignored) {
            return false;
        }
    }

    /**
     * 静默删除由本应用下载的音频文件（用于手动换源后用新文件替换旧本地资源）。
     * 优先通过 MediaStore URI 删除（Android 10+ 无需所有文件访问权限），失败再尝试 File 直删，
     * 全程不跳转权限设置页面。
     */
    @PluginMethod
    public void deleteDownloadedFile(PluginCall call) {
        try {
            String path = call.getString("path");
            String uriStr = call.getString("uri");
            boolean deleted = false;
            boolean existed = false;
            ContentResolver resolver = getContext().getContentResolver();
            if (uriStr != null && uriStr.startsWith("content://")) {
                try {
                    int rows = resolver.delete(Uri.parse(uriStr), null, null);
                    if (rows > 0) deleted = true;
                } catch (Exception ignored) {
                }
            }
            if (!deleted && path != null && !path.isEmpty()) {
                File f = new File(path);
                existed = f.exists();
                if (existed) {
                    try {
                        deleted = f.delete();
                    } catch (Exception ignored) {
                    }
                }
                if (!deleted) {
                    String name = f.getName();
                    String[] projections = new String[]{MediaStore.MediaColumns._ID};
                    // 1) 按绝对路径查 MediaStore
                    try (Cursor c = resolver.query(
                            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                            projections,
                            MediaStore.MediaColumns.DATA + "=?",
                            new String[]{path},
                            null)) {
                        if (c != null && c.moveToFirst()) {
                            long id = c.getLong(0);
                            Uri item = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id);
                            int rows = resolver.delete(item, null, null);
                            if (rows > 0) deleted = true;
                        }
                    } catch (Exception ignored) {
                    }
                    // 2) 按下载目录相对路径 + 文件名查 MediaStore（Android 10+ DATA 可能不可查询）
                    if (!deleted && Build.VERSION.SDK_INT >= 29) {
                        String[] rels = new String[]{
                                Environment.DIRECTORY_MUSIC + "/" + resolveMusicDir().getName() + "/",
                                Environment.DIRECTORY_DOWNLOADS + "/",
                                Environment.DIRECTORY_MUSIC + "/"
                        };
                        for (String rel : rels) {
                            try (Cursor c = resolver.query(
                                    MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                                    projections,
                                    MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                                    new String[]{name, rel},
                                    null)) {
                                if (c != null && c.moveToFirst()) {
                                    long id = c.getLong(0);
                                    Uri item = ContentUris.withAppendedId(MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), id);
                                    int rows = resolver.delete(item, null, null);
                                    if (rows > 0) {
                                        deleted = true;
                                        break;
                                    }
                                }
                            } catch (Exception ignored) {
                            }
                        }
                    }
                }
                if (deleted) {
                    deleteSiblingLyric(path);
                } else if (existed) {
                    // 文件还在但当前无权限删除：返回失败让前端保留新文件并提示，绝不弹权限页打断下载
                    JSObject ret = new JSObject();
                    ret.put("deleted", false);
                    ret.put("exists", true);
                    call.resolve(ret);
                    return;
                }
            }
            JSObject ret = new JSObject();
            ret.put("deleted", deleted || !existed);
            ret.put("exists", !deleted && existed);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("删除旧本地文件失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        try {
            String path = call.getString("path");
            String uriStr = call.getString("uri");
            boolean deleted = false;
            boolean existed = false;
            if (path != null && !path.isEmpty()) {
                File f = new File(path);
                existed = f.exists();
                if (existed) {
                    deleted = f.delete();
                    if (!deleted) {
                        try {
                            int rows = getContext().getContentResolver().delete(
                                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                                    MediaStore.Audio.Media.DATA + "=?",
                                    new String[]{path});
                            if (rows > 0) deleted = true;
                        } catch (Exception ignored) {
                        }
                    }
                    if (!deleted && Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()) {
                        try {
                            Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            getContext().startActivity(intent);
                        } catch (Exception ignored) {
                        }
                        call.reject("需要授予「所有文件访问权限」才能删除本地文件，请在系统设置中开启后重试");
                        return;
                    }
                    if (!deleted) {
                        call.reject("无法删除文件，可能已被移动或占用");
                        return;
                    }
                }
                deleteSiblingLyric(path);
            }
            if (uriStr != null && uriStr.startsWith("content://")) {
                try {
                    int rows = getContext().getContentResolver().delete(Uri.parse(uriStr), null, null);
                    if (rows > 0) deleted = true;
                } catch (Exception ignored) {
                }
            }
            JSObject ret = new JSObject();
            ret.put("deleted", deleted || !existed);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("删除文件失败：" + e.getMessage());
        }
    }

    private String folderDocId(String uriStr) {
        try {
            Uri uri = Uri.parse(uriStr);
            String seg = uri.getLastPathSegment();
            return seg == null ? "" : seg;
        } catch (Exception e) {
            return "";
        }
    }

    private String folderPrefix(String uriStr) {
        String docId = folderDocId(uriStr);
        if (docId.isEmpty()) return "";
        int colon = docId.indexOf(':');
        String volume = colon >= 0 ? docId.substring(0, colon) : "";
        String rel = colon >= 0 ? docId.substring(colon + 1) : docId;
        String base;
        if (volume.isEmpty() || volume.equalsIgnoreCase("primary")) base = "/storage/emulated/0/";
        else base = "/storage/" + volume + "/";
        rel = rel.replaceAll("^/+", "");
        String prefix = base + rel;
        if (!prefix.endsWith("/")) prefix += "/";
        return prefix.toLowerCase();
    }

    private String folderDisplayName(String uriStr) {
        String docId = folderDocId(uriStr);
        if (docId.isEmpty()) return "已选文件夹";
        int colon = docId.indexOf(':');
        String rel = colon >= 0 ? docId.substring(colon + 1) : docId;
        rel = rel.replaceAll("^/+", "").replaceAll("/+$", "");
        if (rel.isEmpty()) return "存储根目录";
        String[] parts = rel.split("/");
        return parts[parts.length - 1];
    }

    @PluginMethod
    public void pickFolder(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(call, intent, "pickFolderResult");
        } catch (Exception e) {
            call.reject("无法打开文件夹选择器：" + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
                JSObject ret = new JSObject();
                ret.put("cancelled", true);
                call.resolve(ret);
                return;
            }
            Uri uri = result.getData().getData();
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                );
            } catch (Exception ignored) {
            }
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("name", folderDisplayName(uri.toString()));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("选择文件夹失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void scanMediaFiles(PluginCall call) {
        try {
            JSArray arr = call.getArray("paths");
            List<String> list = new ArrayList<>();
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    String path = arr.optString(i, "");
                    if (path != null && !path.isEmpty()) list.add(path);
                }
            }
            if (list.isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
                return;
            }
            final int[] remaining = new int[]{list.size()};
            final boolean[] done = new boolean[]{false};
            final JSObject ret = new JSObject();
            ret.put("ok", true);
            Runnable finish = () -> {
                synchronized (done) {
                    if (done[0]) return;
                    done[0] = true;
                }
                call.resolve(ret);
            };
            MediaScannerConnection.scanFile(
                    getContext(),
                    list.toArray(new String[0]),
                    null,
                    (path, uri) -> {
                        synchronized (done) {
                            remaining[0]--;
                            if (remaining[0] <= 0) finish.run();
                        }
                    }
            );
            new Handler(Looper.getMainLooper()).postDelayed(finish, 2500);
        } catch (Exception e) {
            call.reject("刷新媒体库失败：" + e.getMessage());
        }
    }

    private static final String COMMON_TEXT_CHARS =
            "的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从" +
            "周杰伦林俊杰陈奕迅邓紫棋蔡依林孙燕姿王力宏薛之谦李荣浩毛不易华晨宇张杰五月天苏打绿田馥甄张惠妹梁静茹刘若英莫文蔚张学友郭富城黎明刘德华王菲那英刀郎许嵩汪苏泷徐良毛阿敏韩红孙楠" +
            "爱音乐歌曲专辑歌手作词作曲编曲演奏钢琴吉他纯器乐伴唱电影电视原声主题曲插曲片尾曲演唱合唱组合乐队乐团男声女声群星未知合集精选经典流行摇滚民谣电子说唱古风爵士蓝调灵魂轻快舒缓治愈" +
            "锁那鎌田铃木美乡秋叶原千本樱初音未来洛天依花泽香菜茅野爱衣早见沙织水濑祈内田真礼雨宫天高桥李依种田梨沙东山奈央悠木碧竹达彩奈佐仓绫音日高里菜小仓唯上坂堇南条爱乃新田惠海堀绘梨子" +
            "我爱你中国北京上海广州深圳杭州成都武汉南京西安重庆天津苏州长沙郑州东莞青岛沈阳宁波昆明福州无锡厦门南昌贵阳南宁海口兰州太原石家庄长春哈尔滨乌鲁木齐呼和浩特银川西宁拉萨" +
            "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン";

    private static double naturalTextScore(String text) {
        if (text == null || text.isEmpty()) return 0;
        int total = 0;
        int good = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c < 0x80) {
                if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) {
                    total++;
                    good++;
                }
                continue;
            }
            total++;
            if (c >= 0x3040 && c <= 0x30ff) {
                good++;
            } else if (COMMON_TEXT_CHARS.indexOf(c) >= 0) {
                good++;
            }
        }
        return total == 0 ? 0 : (double) good / total;
    }

    private static boolean hasNaturalScript(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c >= 0x3040 && c <= 0x30ff) return true;
            if (c >= 0x4e00 && c <= 0x9fff && COMMON_TEXT_CHARS.indexOf(c) >= 0) return true;
        }
        return false;
    }

    private static String tryRepairGbkOnce(String text) {
        if (text == null || text.isEmpty()) return null;
        try {
            Charset gbk = Charset.forName("GBK");
            byte[] bytes = text.getBytes(gbk);
            CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT);
            String candidate = decoder.decode(ByteBuffer.wrap(bytes)).toString();
            if (candidate.isEmpty() || candidate.equals(text) || candidate.length() >= text.length()) return null;
            if (!hasNaturalScript(candidate)) return null;
            if (naturalTextScore(candidate) < naturalTextScore(text) + 0.22) return null;
            return candidate;
        } catch (Exception ignored) {
            return null;
        }
    }

    /** 修复 UTF-8 被当成 GBK/GB18030 解码造成的歌手/歌名/专辑乱码。 */
    private static String repairGarbledText(String text) {
        if (text == null) return null;
        String current = text;
        for (int round = 0; round < 2; round++) {
            String fixed = tryRepairGbkOnce(current);
            if (fixed == null) break;
            current = fixed;
        }
        return current;
    }

    private static boolean looksGarbled(String text) {
        if (text == null || text.isEmpty()) return false;
        return !repairGarbledText(text).equals(text);
    }

    @PluginMethod
    public void setAudioWatchFolders(PluginCall call) {
        try {
            List<String> prefixes = new ArrayList<>();
            JSArray folders = call.getArray("folders");
            if (folders != null) {
                for (int i = 0; i < folders.length(); i++) {
                    String uriStr = folders.optString(i, "");
                    if (uriStr != null && !uriStr.isEmpty()) {
                        String prefix = folderPrefix(uriStr);
                        if (!prefix.isEmpty() && !prefixes.contains(prefix)) prefixes.add(prefix);
                    }
                }
            }
            synchronized (audioWatchPrefixes) {
                audioWatchPrefixes.clear();
                audioWatchPrefixes.addAll(prefixes);
            }
            registerAudioObserver();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("设置本地音乐监听失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void copyText(PluginCall call) {
        try {
            final String text = call.getString("text", "");
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Context ctx = getContext();
                        ClipboardManager manager = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
                        if (manager != null) {
                            manager.setPrimaryClip(ClipData.newPlainText("PQ音乐", text == null ? "" : text));
                        }
                            JSObject ret = new JSObject();
                            ret.put("ok", manager != null);
                            call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("复制失败：" + e.getMessage());
                    }
                }
            });
        } catch (Exception e) {
            call.reject("复制失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void checkAudioChanges(PluginCall call) {
        try {
            registerAudioObserver();
            triggerAudioDiffAsync();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("检查本地音乐变化失败：" + e.getMessage());
        }
    }

    private void registerAudioObserver() {
        if (audioObserverRegistered) return;
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            audioObserver = new ContentObserver(audioChangeHandler) {
                @Override
                public void onChange(boolean selfChange) {
                    scheduleAudioDiff();
                }

                @Override
                public void onChange(boolean selfChange, Uri uri) {
                    scheduleAudioDiff();
                }
            };
            ctx.getContentResolver().registerContentObserver(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    true,
                    audioObserver
            );
            audioObserverRegistered = true;
        } catch (Exception ignored) {
        }
    }

    private void scheduleAudioDiff() {
        audioChangeHandler.removeCallbacks(audioChangeFlush);
        audioChangeHandler.postDelayed(audioChangeFlush, 320);
    }

    private void triggerAudioDiffAsync() {
        final ExecutorService executor;
        synchronized (audioSyncLock) {
            audioDiffRequested = true;
            if (audioDiffRunning) return;
            audioDiffRunning = true;
            executor = audioSyncExecutor;
        }
        if (executor == null) {
            synchronized (audioSyncLock) {
                audioDiffRunning = false;
                audioDiffRequested = false;
            }
            return;
        }
        try {
            executor.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        while (true) {
                            synchronized (audioSyncLock) {
                                if (!audioDiffRequested) {
                                    audioDiffRunning = false;
                                    return;
                                }
                                audioDiffRequested = false;
                            }
                            try {
                                processAudioChanges();
                            } catch (Exception ignored) {
                            }
                        }
                    } catch (Exception ignored) {
                        synchronized (audioSyncLock) {
                            audioDiffRunning = false;
                        }
                    }
                }
            });
        } catch (Exception ignored) {
            synchronized (audioSyncLock) {
                audioDiffRunning = false;
                audioDiffRequested = false;
            }
        }
    }

    private void notifyAudioChanged(final JSObject data) {
        final PulqueNativePlugin plugin = pluginRef;
        if (plugin == null) return;
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    plugin.notifyListeners("audioLibraryChanged", data);
                } catch (Exception ignored) {
                }
            }
        });
    }

    private boolean pathMatchesPrefixes(String path, List<String> prefixes) {
        if (prefixes == null || prefixes.isEmpty()) return true;
        if (path == null || path.isEmpty()) return false;
        String lower = path.toLowerCase();
        for (String prefix : prefixes) {
            if (prefix != null && !prefix.isEmpty() && lower.startsWith(prefix)) return true;
        }
        return false;
    }

    private static String[] audioFullProjection() {
        return new String[]{
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.TITLE,
                MediaStore.Audio.Media.ARTIST,
                MediaStore.Audio.Media.ALBUM,
                MediaStore.Audio.Media.DURATION,
                MediaStore.Audio.Media.DATA,
                MediaStore.Audio.Media.SIZE,
                MediaStore.Audio.Media.ALBUM_ID,
                MediaStore.Audio.Media.DATE_ADDED,
                MediaStore.Audio.Media.DATE_MODIFIED,
                MediaStore.Audio.Media.MIME_TYPE
        };
    }

    private static String[] audioLightProjection() {
        return new String[]{
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DATA,
                MediaStore.Audio.Media.SIZE,
                MediaStore.Audio.Media.DURATION,
                MediaStore.Audio.Media.DATE_ADDED,
                MediaStore.Audio.Media.DATE_MODIFIED
        };
    }

    private static String audioRowSignature(Cursor cursor) {
        long size = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE));
        long duration = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION));
        long dateAdded = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_ADDED));
        long dateModified = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_MODIFIED));
        return size + ":" + duration + ":" + dateAdded + ":" + dateModified;
    }

    /**
     * 轻量对账 MediaStore 音频表：只查询 _ID/路径/签名，找出新增、修改、删除的条目；
     * 仅对变化的条目走完整标签修复解析，避免每次媒体库变化都全量重扫。
     */
    private void processAudioChanges() {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            ContentResolver resolver = ctx.getContentResolver();
            Uri collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String baseSelection = MediaStore.Audio.Media.IS_MUSIC + " != 0 AND " + MediaStore.Audio.Media.DURATION + " > 3000";
            Map<Long, String> currentPaths = new HashMap<>();
            Map<Long, String> currentSigs = new HashMap<>();
            Cursor cursor = null;
            try {
                cursor = resolver.query(collection, audioLightProjection(), baseSelection, null, null);
                if (cursor != null) {
                    while (cursor.moveToNext()) {
                        long id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID));
                        String path = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATA));
                        if (path == null || path.isEmpty()) continue;
                        currentPaths.put(id, path);
                        currentSigs.put(id, audioRowSignature(cursor));
                    }
                }
            } finally {
                if (cursor != null) cursor.close();
            }

            boolean hadBaseline;
            List<Long> changedIds = new ArrayList<>();
            List<String> removedPaths = new ArrayList<>();
            List<String> prefixes = new ArrayList<>();
            synchronized (audioWatchPrefixes) {
                prefixes.addAll(audioWatchPrefixes);
            }
            synchronized (audioStateLock) {
                hadBaseline = !audioSignatures.isEmpty();
                if (!hadBaseline) {
                    audioKnownPaths.clear();
                    audioKnownPaths.putAll(currentPaths);
                    audioSignatures.clear();
                    audioSignatures.putAll(currentSigs);
                } else {
                    for (Map.Entry<Long, String> entry : currentSigs.entrySet()) {
                        String oldSig = audioSignatures.get(entry.getKey());
                        if (oldSig == null || !oldSig.equals(entry.getValue())) {
                            changedIds.add(entry.getKey());
                        }
                    }
                    for (Map.Entry<Long, String> entry : audioKnownPaths.entrySet()) {
                        if (!currentPaths.containsKey(entry.getKey())) {
                            String removedPath = entry.getValue();
                            if (removedPath != null && !removedPath.isEmpty() && pathMatchesPrefixes(removedPath, prefixes)) {
                                removedPaths.add(removedPath);
                            }
                        }
                    }
                    audioKnownPaths.clear();
                    audioKnownPaths.putAll(currentPaths);
                    audioSignatures.clear();
                    audioSignatures.putAll(currentSigs);
                }
            }
            if (!hadBaseline) {
                // 首次还没有扫描基线：通知渲染层做一次静默校准，后续变化即可增量处理。
                JSObject evt = new JSObject();
                evt.put("full", true);
                notifyAudioChanged(evt);
                return;
            }
            if (changedIds.size() > 200) {
                JSObject evt = new JSObject();
                evt.put("full", true);
                notifyAudioChanged(evt);
                return;
            }

            List<Long> idsToParse = new ArrayList<>();
            for (Long id : changedIds) {
                String path = currentPaths.get(id);
                if (pathMatchesPrefixes(path, prefixes)) idsToParse.add(id);
            }

            JSArray upserted = new JSArray();
            if (!idsToParse.isEmpty()) {
                File coverDir = new File(ctx.getFilesDir(), "local-covers");
                if (!coverDir.exists()) coverDir.mkdirs();
                int offset = 0;
                while (offset < idsToParse.size() && upserted.length() < 200) {
                    int end = Math.min(idsToParse.size(), offset + 150);
                    List<Long> chunk = idsToParse.subList(offset, end);
                    offset = end;
                    StringBuilder placeholders = new StringBuilder();
                    String[] args = new String[chunk.size()];
                    for (int i = 0; i < chunk.size(); i++) {
                        if (i > 0) placeholders.append(",");
                        placeholders.append("?");
                        args[i] = String.valueOf(chunk.get(i));
                    }
                    Cursor detail = null;
                    try {
                        detail = resolver.query(
                                collection,
                                audioFullProjection(),
                                MediaStore.Audio.Media._ID + " IN (" + placeholders + ")",
                                args,
                                null
                        );
                        if (detail != null) {
                            while (detail.moveToNext()) {
                                boolean allowCover = upserted.length() < 30;
                                JSObject item = readAudioCursorRow(detail, collection, coverDir, allowCover);
                                if (item != null) upserted.put(item);
                            }
                        }
                    } catch (Exception ignored) {
                    } finally {
                        if (detail != null) detail.close();
                    }
                }
            }

            if (upserted.length() == 0 && removedPaths.isEmpty()) return;
            JSObject evt = new JSObject();
            evt.put("upserted", upserted);
            JSArray removed = new JSArray();
            for (String path : removedPaths) removed.put(path);
            evt.put("removedPaths", removed);
            notifyAudioChanged(evt);
        } catch (Exception ignored) {
        }
    }

    private JSObject readAudioCursorRow(Cursor cursor, Uri collection, File coverDir, boolean allowCoverExtract) {
        try {
            long id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID));
            String title = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE));
            String artist = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST));
            String album = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM));
            long duration = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION));
            String path = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATA));
            long size = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE));
            long albumId = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM_ID));
            long dateAdded = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_ADDED));
            String mime = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.MIME_TYPE));
            if (path == null || path.isEmpty()) return null;

            boolean unknownArtist = artist == null || artist.isEmpty() || artist.equals("<unknown>") || artist.equals("未知歌手");
            if (album == null || album.isEmpty() || album.equals("<unknown>")) album = "未知专辑";
            String cleanTitle = title == null ? "" : title.trim();
            String lowerTitle = cleanTitle.toLowerCase();
            for (String ext : new String[]{".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".wma", ".ape", ".aiff", ".webm"}) {
                if (lowerTitle.endsWith(ext)) { cleanTitle = cleanTitle.substring(0, cleanTitle.length() - ext.length()); break; }
            }
            boolean hasSeparator = cleanTitle.contains(" - ") || cleanTitle.contains(" – ") || cleanTitle.contains(" — ");
            boolean downloadedAppFile = path.contains("/Music/PQ音乐/") || path.contains("\\Music\\PQ音乐\\")
                    || path.contains("/Music/谱雀音乐/") || path.contains("\\Music\\谱雀音乐\\")
                    || path.contains("/Music/栖音音乐/") || path.contains("\\Music\\栖音音乐\\");
            boolean suspiciousMeta = looksGarbled(cleanTitle) || looksGarbled(artist) || looksGarbled(album);
            // 内嵌标签优先：MediaStore 对部分 ID3/GBK 文件会缓存乱码，尤其是本应用下载后重新写入标签的文件。
            if (unknownArtist || hasSeparator || cleanTitle.isEmpty() || downloadedAppFile || suspiciousMeta) {
                MediaMetadataRetriever tagReader = new MediaMetadataRetriever();
                try {
                    tagReader.setDataSource(path);
                    String metaTitle = tagReader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE);
                    String metaArtist = tagReader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST);
                    String metaAlbum = tagReader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM);
                    if (metaArtist != null) {
                        String a = repairGarbledText(metaArtist.trim());
                        if (!a.isEmpty() && !a.equalsIgnoreCase("<unknown>") && !a.equals("未知歌手")) {
                            artist = a;
                            unknownArtist = false;
                        }
                    }
                    if (metaTitle != null) {
                        String t = repairGarbledText(metaTitle.trim());
                        String tl = t.toLowerCase();
                        for (String ext : new String[]{".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".wma", ".ape", ".aiff", ".webm"}) {
                            if (tl.endsWith(ext)) { t = t.substring(0, t.length() - ext.length()); break; }
                        }
                        if (!t.isEmpty() && !t.equalsIgnoreCase("<unknown>")) cleanTitle = t;
                    }
                    if (metaAlbum != null) {
                        String al = repairGarbledText(metaAlbum.trim());
                        if (!al.isEmpty() && !al.equalsIgnoreCase("<unknown>") && !al.equals("未知专辑")) album = al;
                    }
                } catch (Exception ignored) {
                } finally {
                    try {
                        tagReader.release();
                    } catch (Exception ignored) {
                    }
                }
            }
            // 即使内嵌标签也异常，仍对 MediaStore 返回的字段做一次乱码还原兜底
            cleanTitle = repairGarbledText(cleanTitle).trim();
            if (artist != null) artist = repairGarbledText(artist.trim());
            album = repairGarbledText(album).trim();
            if (album.isEmpty() || album.equals("<unknown>")) album = "未知专辑";
            String[] titleParts = null;
            for (String sep : new String[]{" - ", " – ", " — "}) {
                int sepIndex = cleanTitle.indexOf(sep);
                if (sepIndex > 0) { titleParts = new String[]{cleanTitle.substring(0, sepIndex), cleanTitle.substring(sepIndex + sep.length())}; break; }
            }
            if (titleParts != null) {
                String left = titleParts[0].trim();
                String right = titleParts[1].trim();
                if (unknownArtist) {
                    artist = left;
                    cleanTitle = right;
                } else if (artist != null && artist.equalsIgnoreCase(left)) {
                    cleanTitle = right;
                } else if (artist != null && artist.equalsIgnoreCase(right)) {
                    cleanTitle = left;
                }
            }
            if (cleanTitle.isEmpty()) cleanTitle = new File(path).getName();
            title = cleanTitle;
            if (unknownArtist && (artist == null || artist.isEmpty())) artist = "未知歌手";
            if (artist == null || artist.trim().isEmpty()) artist = "未知歌手";
            String coverPath = null;
            File coverFile = new File(coverDir, id + ".jpg");
            if (coverFile.exists() && coverFile.length() > 0) {
                coverPath = coverFile.getAbsolutePath();
            } else if (allowCoverExtract) {
                MediaMetadataRetriever mmr = new MediaMetadataRetriever();
                try {
                    mmr.setDataSource(path);
                    byte[] pic = mmr.getEmbeddedPicture();
                    if (pic != null && pic.length > 0) {
                        FileOutputStream fos = new FileOutputStream(coverFile);
                        fos.write(pic);
                        fos.close();
                        coverPath = coverFile.getAbsolutePath();
                    }
                } catch (Exception ignored) {
                } finally {
                    try {
                        mmr.release();
                    } catch (Exception ignored) {
                    }
                }
            }
            JSObject item = new JSObject();
            item.put("id", String.valueOf(id));
            item.put("title", title);
            item.put("artist", artist);
            item.put("album", album);
            item.put("duration", duration);
            item.put("path", path);
            item.put("uri", ContentUris.withAppendedId(collection, id).toString());
            item.put("size", size);
            item.put("albumId", String.valueOf(albumId));
            item.put("dateAdded", dateAdded * 1000L);
            if (mime != null) item.put("mime", mime);
            if (coverPath != null) item.put("coverPath", coverPath);
            return item;
        } catch (Exception e) {
            return null;
        }
    }

    @PluginMethod
    public void scanAudio(PluginCall call) {
        JSArray items = new JSArray();
        Cursor cursor = null;
        try {
            Uri collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
            String[] projection = audioFullProjection();
            List<String> folderPrefixes = new ArrayList<>();
            try {
                JSArray folders = call.getArray("folders");
                if (folders != null) {
                    for (int i = 0; i < folders.length(); i++) {
                        String uriStr = folders.optString(i, "");
                        if (uriStr != null && !uriStr.isEmpty()) {
                            String prefix = folderPrefix(uriStr);
                            if (!prefix.isEmpty() && !folderPrefixes.contains(prefix)) folderPrefixes.add(prefix);
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            String selection = MediaStore.Audio.Media.IS_MUSIC + " != 0 AND " + MediaStore.Audio.Media.DURATION + " > 3000";
            cursor = getContext().getContentResolver().query(collection, projection, selection, null, MediaStore.Audio.Media.DATE_ADDED + " DESC");
            // 本地歌曲内嵌封面属于用户本地资源缓存，放 filesDir 而不是 cacheDir，避免被系统清理后反复走线上匹配。
            File coverDir = new File(getContext().getFilesDir(), "local-covers");
            if (!coverDir.exists()) coverDir.mkdirs();
            int count = 0;
            Map<Long, String> scannedPaths = new HashMap<>();
            Map<Long, String> scannedSigs = new HashMap<>();
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    long id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID));
                    String path = cursor.getString(cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATA));
                    if (path == null || path.isEmpty()) continue;
                    scannedPaths.put(id, path);
                    scannedSigs.put(id, audioRowSignature(cursor));
                    if (count >= 1500) continue;
                    if (!folderPrefixes.isEmpty() && !pathMatchesPrefixes(path, folderPrefixes)) continue;
                    JSObject item = readAudioCursorRow(cursor, collection, coverDir, count < 250);
                    if (item == null) continue;
                    items.put(item);
                    count++;
                }
            }
            synchronized (audioStateLock) {
                audioKnownPaths.clear();
                audioKnownPaths.putAll(scannedPaths);
                audioSignatures.clear();
                audioSignatures.putAll(scannedSigs);
            }
            JSObject ret = new JSObject();
            ret.put("items", items);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("扫描本地音乐失败：" + e.getMessage());
        } finally {
            if (cursor != null) cursor.close();
        }
    }
    /**
     * 懒提取本地歌曲自身封面（仅读本地文件：缓存 → 同目录 cover/folder/album/front/同名图 → 音频内嵌封面）。
     * 不发起任何网络请求；找不到时返回空对象，由前端再决定是否允许线上匹配兜底。
     */
    @PluginMethod
    public void readEmbeddedCover(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            String path = call.getString("path");
            String key = call.getString("key", "");
            if (path == null || path.isEmpty()) {
                call.resolve(ret);
                return;
            }
            File coverDir = new File(getContext().getFilesDir(), "local-covers");
            if (!coverDir.exists()) coverDir.mkdirs();
            String safeKey = key == null ? "" : key.replaceAll("[^a-zA-Z0-9_-]", "_");
            if (safeKey.isEmpty()) safeKey = Integer.toHexString(path.hashCode());
            if (safeKey.length() > 80) safeKey = safeKey.substring(0, 80);
            File coverFile = new File(coverDir, safeKey + ".jpg");
            if (coverFile.exists() && coverFile.length() > 0) {
                ret.put("coverPath", coverFile.getAbsolutePath());
                call.resolve(ret);
                return;
            }
            File audioFile = new File(path);
            File parent = audioFile.getParentFile();
            if (parent != null && parent.isDirectory()) {
                File[] siblings = parent.listFiles();
                if (siblings != null) {
                    Map<String, File> byName = new HashMap<>();
                    for (File f : siblings) {
                        if (f != null && f.isFile() && f.length() > 0) {
                            byName.put(f.getName().toLowerCase(), f);
                        }
                    }
                    String audioName = audioFile.getName().toLowerCase();
                    int dot = audioName.lastIndexOf('.');
                    String stem = dot > 0 ? audioName.substring(0, dot) : audioName;
                    String[] baseCandidates = new String[]{"cover", "folder", "album", "front", "albumart", stem};
                    String[] exts = new String[]{".jpg", ".jpeg", ".png", ".webp"};
                    for (String base : baseCandidates) {
                        if (base == null || base.isEmpty()) continue;
                        for (String ext : exts) {
                            File sidecar = byName.get(base + ext);
                            if (sidecar == null) continue;
                            FileInputStream in = null;
                            FileOutputStream out = null;
                            try {
                                in = new FileInputStream(sidecar);
                                out = new FileOutputStream(coverFile);
                                byte[] buf = new byte[8192];
                                int n;
                                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                                out.flush();
                            } catch (Exception ignored) {
                            } finally {
                                try { if (in != null) in.close(); } catch (Exception ignored) {}
                                try { if (out != null) out.close(); } catch (Exception ignored) {}
                            }
                            if (coverFile.exists() && coverFile.length() > 0) {
                                ret.put("coverPath", coverFile.getAbsolutePath());
                                call.resolve(ret);
                                return;
                            }
                            if (coverFile.exists()) coverFile.delete();
                        }
                    }
                }
            }
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            try {
                mmr.setDataSource(path);
                byte[] pic = mmr.getEmbeddedPicture();
                if (pic != null && pic.length > 0) {
                    FileOutputStream fos = new FileOutputStream(coverFile);
                    try {
                        fos.write(pic);
                        fos.flush();
                    } finally {
                        try { fos.close(); } catch (Exception ignored) {}
                    }
                    if (coverFile.exists() && coverFile.length() > 0) {
                        ret.put("coverPath", coverFile.getAbsolutePath());
                    }
                }
            } catch (Exception ignored) {
            } finally {
                try { mmr.release(); } catch (Exception ignored) {}
            }
            call.resolve(ret);
        } catch (Exception e) {
            call.resolve(new JSObject());
        }
    }

    @PluginMethod
    public void readTextFile(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null || path.isEmpty()) {
                call.reject("路径为空");
                return;
            }
            File file = new File(path);
            if (!file.exists() || !file.isFile()) {
                call.reject("文件不存在");
                return;
            }
            if (file.length() > 2 * 1024 * 1024) {
                call.reject("文件过大");
                return;
            }
            FileInputStream fis = new FileInputStream(file);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = fis.read(buf)) > 0) bos.write(buf, 0, n);
            fis.close();
            String text = decodeTextBytes(bos.toByteArray());
            JSObject ret = new JSObject();
            ret.put("text", text);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取文件失败：" + e.getMessage());
        }
    }

    /** 读取本地 .lrc/.txt：优先按 BOM 识别 UTF-16/UTF-8，无 BOM 时严格校验 UTF-8，失败则回退 GB18030。 */
    private static String decodeTextBytes(byte[] bytes) {
        int n = bytes.length;
        if (n >= 3 && (bytes[0] & 0xff) == 0xEF && (bytes[1] & 0xff) == 0xBB && (bytes[2] & 0xff) == 0xBF) {
            return new String(bytes, 3, n - 3, StandardCharsets.UTF_8);
        }
        if (n >= 2 && (bytes[0] & 0xff) == 0xFF && (bytes[1] & 0xff) == 0xFE) {
            return new String(bytes, 2, n - 2, StandardCharsets.UTF_16LE);
        }
        if (n >= 2 && (bytes[0] & 0xff) == 0xFE && (bytes[1] & 0xff) == 0xFF) {
            return new String(bytes, 2, n - 2, StandardCharsets.UTF_16BE);
        }
        try {
            java.nio.charset.CharsetDecoder dec = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                    .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT);
            return dec.decode(java.nio.ByteBuffer.wrap(bytes)).toString();
        } catch (Exception ignored) {
            try {
                return new String(bytes, java.nio.charset.Charset.forName("GB18030"));
            } catch (Exception e2) {
                return new String(bytes, StandardCharsets.UTF_8);
            }
        }
    }

    private static int readLe32(byte[] b, int off) {
        return (b[off] & 0xff) | ((b[off + 1] & 0xff) << 8) | ((b[off + 2] & 0xff) << 16) | ((b[off + 3] & 0xff) << 24);
    }

    private static String decodeId3Uslt(byte[] d, int start, int end) {
        try {
            if (end - start < 5) return "";
            int enc = d[start] & 0xff;
            int p = start + 4; // 跳过 encoding(1) + language(3)
            if (enc == 1 || enc == 2) {
                while (p + 1 < end) {
                    if (d[p] == 0 && d[p + 1] == 0) {
                        p += 2;
                        break;
                    }
                    p += 2;
                }
            } else {
                while (p < end && d[p] != 0) p++;
                if (p < end) p++;
            }
            if (p >= end) return "";
            byte[] text = new byte[end - p];
            System.arraycopy(d, p, text, 0, text.length);
            if (enc == 3) return new String(text, StandardCharsets.UTF_8).trim();
            if (enc == 2) return new String(text, StandardCharsets.UTF_16BE).trim();
            if (enc == 1) {
                // 兼容 1.7.30 及更早版本写出的旧 USLT：空 descriptor 后多了一个 0x00，
                // 真正文本从 [00 FF FE ...] 开始，按 UTF-16LE 解码会整体错位成乱码。这里把错位的 0 跳过。
                if (text.length >= 3 && text[0] == 0 && (text[1] & 0xff) == 0xFF && (text[2] & 0xff) == 0xFE) {
                    byte[] fixed = new byte[text.length - 1];
                    System.arraycopy(text, 1, fixed, 0, fixed.length);
                    text = fixed;
                } else if (text.length >= 3 && text[0] == 0 && (text[1] & 0xff) == 0xFE && (text[2] & 0xff) == 0xFF) {
                    byte[] fixed = new byte[text.length - 1];
                    System.arraycopy(text, 1, fixed, 0, fixed.length);
                    text = fixed;
                }
                java.nio.charset.Charset cs = StandardCharsets.UTF_16LE;
                int offset = 0;
                if (text.length >= 2 && (text[0] & 0xff) == 0xFE && (text[1] & 0xff) == 0xFF) {
                    cs = StandardCharsets.UTF_16BE;
                    offset = 2;
                } else if (text.length >= 2 && (text[0] & 0xff) == 0xFF && (text[1] & 0xff) == 0xFE) {
                    offset = 2;
                }
                String val = new String(text, offset, text.length - offset, cs).trim();
                // 少数旧文件标签声明 UTF-16 实际是 GBK，做一次兜底修复
                return looksGarbled(val) ? repairGarbledText(val) : val;
            }
            return new String(text, StandardCharsets.ISO_8859_1).trim();
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String extractId3Lyric(byte[] data) {
        try {
            if (data.length < 16 || data[0] != 'I' || data[1] != 'D' || data[2] != '3') return "";
            int ver = data[3] & 0xff;
            int flags = data[5] & 0xff;
            int tagSize = ((data[6] & 0x7f) << 21) | ((data[7] & 0x7f) << 14) | ((data[8] & 0x7f) << 7) | (data[9] & 0x7f);
            int limit = Math.min(data.length, 10 + tagSize);
            int pos = 10;
            if ((flags & 0x40) != 0 && ver >= 3) {
                int extSize = ver == 4
                        ? (((data[pos] & 0x7f) << 21) | ((data[pos + 1] & 0x7f) << 14) | ((data[pos + 2] & 0x7f) << 7) | (data[pos + 3] & 0x7f))
                        : (((data[pos] & 0xff) << 24) | ((data[pos + 1] & 0xff) << 16) | ((data[pos + 2] & 0xff) << 8) | (data[pos + 3] & 0xff));
                pos += extSize;
            }
            String best = "";
            while (pos + (ver == 2 ? 6 : 10) <= limit) {
                String id;
                int size;
                int headerLen;
                if (ver == 2) {
                    id = new String(data, pos, 3, StandardCharsets.ISO_8859_1);
                    size = ((data[pos + 3] & 0xff) << 16) | ((data[pos + 4] & 0xff) << 8) | (data[pos + 5] & 0xff);
                    headerLen = 6;
                } else {
                    id = new String(data, pos, 4, StandardCharsets.ISO_8859_1);
                    if (ver == 4) {
                        size = ((data[pos + 4] & 0x7f) << 21) | ((data[pos + 5] & 0x7f) << 14) | ((data[pos + 6] & 0x7f) << 7) | (data[pos + 7] & 0x7f);
                    } else {
                        size = ((data[pos + 4] & 0xff) << 24) | ((data[pos + 5] & 0xff) << 16) | ((data[pos + 6] & 0xff) << 8) | (data[pos + 7] & 0xff);
                    }
                    headerLen = 10;
                }
                if (size <= 0 || pos + headerLen + size > limit) break;
                boolean isUslt = (ver == 2 && "ULT".equals(id)) || (ver != 2 && ("USLT".equals(id) || "ULUS".equals(id)));
                if (isUslt) {
                    String text = decodeId3Uslt(data, pos + headerLen, pos + headerLen + size);
                    if (text.length() > best.length()) best = text;
                }
                pos += headerLen + size;
            }
            return best;
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String extractFlacLyric(byte[] data) {
        try {
            if (data.length < 8 || data[0] != 'f' || data[1] != 'L' || data[2] != 'a' || data[3] != 'C') return "";
            int pos = 4;
            while (pos + 4 <= data.length) {
                int type = data[pos] & 0x7f;
                boolean last = (data[pos] & 0x80) != 0;
                int size = ((data[pos + 1] & 0xff) << 16) | ((data[pos + 2] & 0xff) << 8) | (data[pos + 3] & 0xff);
                int start = pos + 4;
                int end = start + size;
                if (end > data.length) break;
                if (type == 4) {
                    int p = start;
                    if (p + 4 > end) return "";
                    int vendorLen = readLe32(data, p);
                    p += 4 + vendorLen;
                    if (p + 4 > end) return "";
                    int count = readLe32(data, p);
                    p += 4;
                    String best = "";
                    for (int i = 0; i < count && p + 4 <= end; i++) {
                        int len = readLe32(data, p);
                        p += 4;
                        if (len < 0 || p + len > end) break;
                        String comment = new String(data, p, len, StandardCharsets.UTF_8);
                        p += len;
                        int eq = comment.indexOf('=');
                        if (eq <= 0) continue;
                        String key = comment.substring(0, eq).trim().toUpperCase();
                        if (key.equals("LYRICS") || key.equals("UNSYNCEDLYRICS") || key.equals("LYRIC")) {
                            String val = comment.substring(eq + 1).trim();
                            if (val.length() > best.length()) best = val;
                        }
                    }
                    return best;
                }
                pos = end;
                if (last) break;
            }
            return "";
        } catch (Exception ignored) {
            return "";
        }
    }

    // ===================== M4A / MP4 标签读写（QQ 320k AAC 下载资源） =====================
    // QQ 回响直链返回的是 .m4a（MP4 容器）。为了让下载后的 M4A 和 MP3 一样带标题/歌手/封面/内嵌歌词，
    // 这里实现最小但完整的 moov.udta.meta.ilst 写入，并在 moov 位于 mdat 之前时修正 stco/co64 偏移。
    private static class Mp4Box {
        final int start;
        final long size;
        final int header;
        final String type;
        Mp4Box(int start, long size, int header, String type) {
            this.start = start;
            this.size = size;
            this.header = header;
            this.type = type;
        }
        int end() {
            long e = start + size;
            return (int) Math.min(Integer.MAX_VALUE, e);
        }
    }

    private static List<Mp4Box> parseMp4Boxes(byte[] d, int start, int end) {
        List<Mp4Box> boxes = new ArrayList<>();
        int pos = start;
        int guard = 0;
        while (pos + 8 <= end && guard++ < 4096) {
            long size = readBe32(d, pos) & 0xffffffffL;
            String type = new String(d, pos + 4, 4, StandardCharsets.ISO_8859_1);
            int header = 8;
            if (size == 1) {
                if (pos + 16 > end) break;
                size = readBe64(d, pos + 8);
                header = 16;
            } else if (size == 0) {
                size = (long) end - pos;
            }
            if (size < header) break;
            long next = (long) pos + size;
            if (next > end) break;
            boxes.add(new Mp4Box(pos, size, header, type));
            pos = (int) next;
        }
        return boxes;
    }

    private static Mp4Box findMp4Box(List<Mp4Box> boxes, String type) {
        for (Mp4Box b : boxes) {
            if (type.equals(b.type)) return b;
        }
        return null;
    }

    private static int readBe32(byte[] b, int off) {
        return ((b[off] & 0xff) << 24) | ((b[off + 1] & 0xff) << 16) | ((b[off + 2] & 0xff) << 8) | (b[off + 3] & 0xff);
    }

    private static long readBe64(byte[] b, int off) {
        return ((long) (b[off] & 0xff) << 56)
                | ((long) (b[off + 1] & 0xff) << 48)
                | ((long) (b[off + 2] & 0xff) << 40)
                | ((long) (b[off + 3] & 0xff) << 32)
                | ((long) (b[off + 4] & 0xff) << 24)
                | ((long) (b[off + 5] & 0xff) << 16)
                | ((long) (b[off + 6] & 0xff) << 8)
                | ((long) (b[off + 7] & 0xff));
    }

    private static void putBe32(byte[] b, int off, long v) {
        b[off] = (byte) ((v >> 24) & 0xff);
        b[off + 1] = (byte) ((v >> 16) & 0xff);
        b[off + 2] = (byte) ((v >> 8) & 0xff);
        b[off + 3] = (byte) (v & 0xff);
    }

    private static void putBe64(byte[] b, int off, long v) {
        b[off] = (byte) ((v >> 56) & 0xff);
        b[off + 1] = (byte) ((v >> 48) & 0xff);
        b[off + 2] = (byte) ((v >> 40) & 0xff);
        b[off + 3] = (byte) ((v >> 32) & 0xff);
        b[off + 4] = (byte) ((v >> 24) & 0xff);
        b[off + 5] = (byte) ((v >> 16) & 0xff);
        b[off + 6] = (byte) ((v >> 8) & 0xff);
        b[off + 7] = (byte) (v & 0xff);
    }

    private static void writeBe32(ByteArrayOutputStream out, long v) {
        out.write((int) ((v >> 24) & 0xff));
        out.write((int) ((v >> 16) & 0xff));
        out.write((int) ((v >> 8) & 0xff));
        out.write((int) (v & 0xff));
    }

    private static byte[] mp4BoxBytes(byte[] type, byte[] payload) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        writeBe32(out, 8L + payload.length);
        out.write(type, 0, Math.min(4, type.length));
        for (int i = Math.min(4, type.length); i < 4; i++) out.write(0);
        out.write(payload, 0, payload.length);
        return out.toByteArray();
    }

    private static byte[] mp4Box(String type, byte[] payload) {
        return mp4BoxBytes(type.getBytes(StandardCharsets.ISO_8859_1), payload);
    }

    private static byte[] mp4DataAtom(int dataType, byte[] payload) {
        ByteArrayOutputStream p = new ByteArrayOutputStream();
        writeBe32(p, dataType & 0xffffffffL);
        writeBe32(p, 0);
        p.write(payload, 0, payload.length);
        return mp4Box("data", p.toByteArray());
    }

    private static byte[] mp4TextItem(byte[] itemType, String value) {
        if (value == null || value.isEmpty()) return null;
        return mp4BoxBytes(itemType, mp4DataAtom(1, value.getBytes(StandardCharsets.UTF_8)));
    }

    private static void patchMp4ChunkOffsets(byte[] buf, int start, int end, long delta, int threshold) {
        List<Mp4Box> boxes = parseMp4Boxes(buf, start, end);
        for (Mp4Box b : boxes) {
            if ("stco".equals(b.type)) {
                int p = b.start + b.header;
                if (p + 8 > b.end()) continue;
                long count = readBe32(buf, p + 4) & 0xffffffffL;
                int entries = p + 8;
                long maxCount = (b.end() - entries) / 4;
                if (count > maxCount) count = maxCount;
                for (int i = 0; i < (int) count; i++) {
                    int off = entries + i * 4;
                    long old = readBe32(buf, off) & 0xffffffffL;
                    if (old >= threshold) putBe32(buf, off, old + delta);
                }
            } else if ("co64".equals(b.type)) {
                int p = b.start + b.header;
                if (p + 8 > b.end()) continue;
                long count = readBe32(buf, p + 4) & 0xffffffffL;
                int entries = p + 8;
                long maxCount = (b.end() - entries) / 8;
                if (count > maxCount) count = maxCount;
                for (int i = 0; i < (int) count; i++) {
                    int off = entries + i * 8;
                    long old = readBe64(buf, off);
                    if (old >= threshold) putBe64(buf, off, old + delta);
                }
            } else if ("trak".equals(b.type) || "mdia".equals(b.type) || "minf".equals(b.type) || "stbl".equals(b.type)) {
                patchMp4ChunkOffsets(buf, b.start + b.header, b.end(), delta, threshold);
            }
        }
    }

    private void writeM4aTags(File file, String title, String artist, String album, byte[] cover, String lyric) throws Exception {
        byte[] original = readAllBytes(file);
        List<Mp4Box> top = parseMp4Boxes(original, 0, original.length);
        Mp4Box moov = findMp4Box(top, "moov");
        if (moov == null) throw new Exception("M4A 文件缺少 moov 盒");
        List<Mp4Box> moovChildren = parseMp4Boxes(original, moov.start + moov.header, moov.end());

        ByteArrayOutputStream items = new ByteArrayOutputStream();
        byte[] typeNam = new byte[]{(byte) 0xA9, 'n', 'a', 'm'};
        byte[] typeArt = new byte[]{(byte) 0xA9, 'A', 'R', 'T'};
        byte[] typeAlb = new byte[]{(byte) 0xA9, 'a', 'l', 'b'};
        byte[] typeLyr = new byte[]{(byte) 0xA9, 'l', 'y', 'r'};
        byte[] item;
        if ((item = mp4TextItem(typeNam, title)) != null) items.write(item);
        if ((item = mp4TextItem(typeArt, artist)) != null) items.write(item);
        if ((item = mp4TextItem(typeAlb, album)) != null) items.write(item);
        if (cover != null && cover.length > 0) {
            boolean png = cover.length > 4 && (cover[0] & 0xff) == 0x89 && cover[1] == 'P' && cover[2] == 'N' && cover[3] == 'G';
            byte[] covrPayload = mp4DataAtom(png ? 14 : 13, cover);
            items.write(mp4Box("covr", covrPayload));
        }
        if ((item = mp4TextItem(typeLyr, lyric)) != null) items.write(item);
        byte[] ilst = mp4Box("ilst", items.toByteArray());

        ByteArrayOutputStream hdlrPayload = new ByteArrayOutputStream();
        writeBe32(hdlrPayload, 0);
        writeBe32(hdlrPayload, 0);
        hdlrPayload.write("mdir".getBytes(StandardCharsets.ISO_8859_1));
        hdlrPayload.write(new byte[12]);
        hdlrPayload.write(0);
        byte[] hdlr = mp4Box("hdlr", hdlrPayload.toByteArray());

        ByteArrayOutputStream metaPayload = new ByteArrayOutputStream();
        writeBe32(metaPayload, 0); // meta 盒 version/flags
        metaPayload.write(hdlr);
        metaPayload.write(ilst);
        byte[] meta = mp4Box("meta", metaPayload.toByteArray());
        byte[] udta = mp4Box("udta", meta);

        ByteArrayOutputStream newMoovPayload = new ByteArrayOutputStream();
        for (Mp4Box b : moovChildren) {
            // 旧的 udta 整体替换，避免重复 ilst 导致播放器读取到旧标签
            if ("udta".equals(b.type)) continue;
            newMoovPayload.write(original, b.start, b.end() - b.start);
        }
        newMoovPayload.write(udta);
        byte[] moovPayloadBytes = newMoovPayload.toByteArray();
        long newMoovSize = 8L + moovPayloadBytes.length;
        if (newMoovSize > 0xffffffffL) throw new Exception("M4A 标签过大");
        ByteArrayOutputStream moovOut = new ByteArrayOutputStream();
        writeBe32(moovOut, newMoovSize);
        moovOut.write("moov".getBytes(StandardCharsets.ISO_8859_1));
        moovOut.write(moovPayloadBytes, 0, moovPayloadBytes.length);
        byte[] newMoov = moovOut.toByteArray();

        long delta = newMoovSize - moov.size;
        boolean moovBeforeMdat = false;
        for (Mp4Box b : top) {
            if ("mdat".equals(b.type) && b.start >= moov.end()) {
                moovBeforeMdat = true;
                break;
            }
        }
        if (delta != 0 && moovBeforeMdat) {
            patchMp4ChunkOffsets(newMoov, 8, newMoov.length, delta, moov.end());
        }

        File tmp = new File(file.getParentFile(), file.getName() + ".pulque-tmp");
        FileOutputStream fos = new FileOutputStream(tmp);
        for (Mp4Box b : top) {
            if (b.start == moov.start) {
                fos.write(newMoov);
            } else {
                fos.write(original, b.start, b.end() - b.start);
            }
        }
        fos.flush();
        fos.close();
        File backup = new File(file.getParentFile(), file.getName() + ".pulque-bak");
        if (backup.exists()) backup.delete();
        if (!file.renameTo(backup)) {
            tmp.delete();
            throw new Exception("无法替换原文件");
        }
        if (!tmp.renameTo(file)) {
            backup.renameTo(file);
            tmp.delete();
            throw new Exception("无法写入新文件");
        }
        backup.delete();
    }

    private static String extractM4aLyric(byte[] data) {
        try {
            List<Mp4Box> top = parseMp4Boxes(data, 0, data.length);
            Mp4Box moov = findMp4Box(top, "moov");
            if (moov == null) return "";
            List<Mp4Box> moovChildren = parseMp4Boxes(data, moov.start + moov.header, moov.end());
            Mp4Box udta = findMp4Box(moovChildren, "udta");
            if (udta == null) return "";
            List<Mp4Box> udtaChildren = parseMp4Boxes(data, udta.start + udta.header, udta.end());
            Mp4Box meta = findMp4Box(udtaChildren, "meta");
            if (meta == null) return "";
            int metaPayloadStart = meta.start + meta.header;
            List<Mp4Box> metaChildren = parseMp4Boxes(data, metaPayloadStart + 4, meta.end());
            Mp4Box ilst = findMp4Box(metaChildren, "ilst");
            if (ilst == null) {
                metaChildren = parseMp4Boxes(data, metaPayloadStart, meta.end());
                ilst = findMp4Box(metaChildren, "ilst");
            }
            if (ilst == null) return "";
            String best = "";
            List<Mp4Box> items = parseMp4Boxes(data, ilst.start + ilst.header, ilst.end());
            for (Mp4Box item : items) {
                boolean lyricItem = "\u00A9lyr".equals(item.type);
                if (!lyricItem && "----".equals(item.type)) {
                    // freeform 歌词：item 内存在 mean/name/data，且 data 文本像歌词时才采用
                    lyricItem = true;
                }
                if (!lyricItem) continue;
                List<Mp4Box> subs = parseMp4Boxes(data, item.start + item.header, item.end());
                for (Mp4Box sub : subs) {
                    if (!"data".equals(sub.type)) continue;
                    int p = sub.start + sub.header;
                    if (p + 8 > sub.end()) continue;
                    int dataType = readBe32(data, p);
                    int len = sub.end() - (p + 8);
                    if (len <= 0) continue;
                    byte[] payload = new byte[len];
                    System.arraycopy(data, p + 8, payload, 0, len);
                    String text;
                    if (dataType == 2) {
                        text = new String(payload, StandardCharsets.UTF_16BE);
                    } else {
                        text = new String(payload, StandardCharsets.UTF_8);
                    }
                    text = text.replace("\uFEFF", "").trim();
                    if ("----".equals(item.type) && !(text.contains("[") && text.length() > 8)) continue;
                    if (text.length() > best.length()) best = text;
                }
            }
            return best;
        } catch (Exception ignored) {
            return "";
        }
    }

    /** 读取本地音频文件内嵌歌词（ID3v2 USLT / FLAC VORBIS_COMMENT LYRICS / M4A ilst ©lyr）。 */
    @PluginMethod
    public void readEmbeddedLyric(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("lyric", "");
        try {
            String path = call.getString("path");
            if (path == null || path.isEmpty()) {
                call.resolve(ret);
                return;
            }
            File file = new File(path);
            if (!file.exists() || !file.isFile()) {
                call.resolve(ret);
                return;
            }
            String lower = path.toLowerCase();
            boolean m4a = lower.endsWith(".m4a") || lower.endsWith(".mp4") || lower.endsWith(".aac");
            long cap = m4a ? 64L * 1024 * 1024 : 8L * 1024 * 1024;
            long maxBytes = Math.min(file.length(), cap);
            byte[] data = new byte[(int) maxBytes];
            FileInputStream fis = new FileInputStream(file);
            int read = 0;
            while (read < data.length) {
                int n = fis.read(data, read, data.length - read);
                if (n <= 0) break;
                read += n;
            }
            fis.close();
            String lyric = "";
            if (lower.endsWith(".mp3")) lyric = extractId3Lyric(data);
            else if (lower.endsWith(".flac")) lyric = extractFlacLyric(data);
            else if (m4a) lyric = extractM4aLyric(data);
            ret.put("lyric", lyric == null ? "" : lyric);
            call.resolve(ret);
        } catch (Exception ignored) {
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void getDeviceName(PluginCall call) {
        JSObject ret = new JSObject();
        String name = (Build.MANUFACTURER + " " + Build.MODEL).trim();
        if (name.isEmpty()) name = "Android 设备";
        ret.put("name", name);
        call.resolve(ret);
    }

    /** 更新包签名必须与当前已安装应用完全一致，拒绝任何被替换/二次打包的 APK 进入安装器 */
    private Set<String> signerFingerprints(PackageInfo info) {
        Set<String> out = new HashSet<>();
        try {
            Signature[] sigs = null;
            if (info != null) {
                if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
                    sigs = info.signingInfo.hasMultipleSigners()
                            ? info.signingInfo.getApkContentsSigners()
                            : info.signingInfo.getSigningCertificateHistory();
                }
                if ((sigs == null || sigs.length == 0)) sigs = info.signatures;
            }
            if (sigs == null) return out;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature sig : sigs) {
                if (sig == null) continue;
                byte[] digest = md.digest(sig.toByteArray());
                StringBuilder sb = new StringBuilder();
                for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
                out.add(sb.toString());
                md.reset();
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private boolean verifyUpdateApkSignature(File file) {
        try {
            PackageManager pm = getContext().getPackageManager();
            PackageInfo current = pm.getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNATURES);
            PackageInfo archive = pm.getPackageArchiveInfo(file.getAbsolutePath(), PackageManager.GET_SIGNATURES);
            Set<String> expected = signerFingerprints(current);
            Set<String> actual = signerFingerprints(archive);
            return !expected.isEmpty() && expected.equals(actual);
        } catch (Exception e) {
            return false;
        }
    }

    @PluginMethod
    public void downloadUpdateApk(PluginCall call) {
        try {
            String url = call.getString("url");
            String fileName = sanitizeFileName(call.getString("fileName", "pulque-update.apk"));
            String expectedSha256 = call.getString("expectedSha256", "");
            Double expectedSizeRaw = call.getDouble("expectedSize", 0.0);
            long expectedSize = expectedSizeRaw == null ? 0L : expectedSizeRaw.longValue();
            if (url == null || url.isEmpty()) {
                call.reject("更新地址为空");
                return;
            }
            if (!fileName.toLowerCase().endsWith(".apk")) fileName = fileName + ".apk";
            File dir = new File(getContext().getCacheDir(), "updates");
            if (!dir.exists()) dir.mkdirs();
            File outFile = new File(dir, fileName);
            OkHttpClient client = new OkHttpClient.Builder()
                    .connectTimeout(30, TimeUnit.SECONDS)
                    .readTimeout(120, TimeUnit.SECONDS)
                    .writeTimeout(30, TimeUnit.SECONDS)
                    .followRedirects(true)
                    .followSslRedirects(true)
                    .build();
            Request.Builder rb = new Request.Builder().url(url).get();
            rb.header("User-Agent", UA);
            JSObject headers = call.getObject("headers");
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.getString(key);
                    if (value != null) rb.header(key, value);
                }
            }
            Response response = client.newCall(rb.build()).execute();
            try {
                if (!response.isSuccessful()) {
                    call.reject("下载更新失败（HTTP " + response.code() + "）");
                    return;
                }
                if (response.body() == null) {
                    call.reject("下载更新失败：响应为空");
                    return;
                }
                InputStream in = response.body().byteStream();
                FileOutputStream fos = new FileOutputStream(outFile);
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                byte[] buf = new byte[16384];
                int n;
                long total = 0;
                while ((n = in.read(buf)) > 0) {
                    fos.write(buf, 0, n);
                    md.update(buf, 0, n);
                    total += n;
                }
                fos.flush();
                fos.close();
                in.close();
                if (expectedSize > 0 && total != expectedSize) {
                    outFile.delete();
                    call.reject("更新包大小校验失败，已删除临时文件");
                    return;
                }
                if (expectedSha256 != null && !expectedSha256.isEmpty()) {
                    StringBuilder sb = new StringBuilder();
                    for (byte b : md.digest()) sb.append(String.format("%02x", b & 0xff));
                    String actual = sb.toString();
                    if (!actual.equalsIgnoreCase(expectedSha256.trim())) {
                        outFile.delete();
                        call.reject("更新包 SHA-256 校验失败，已拒绝安装");
                        return;
                    }
                }
                if (!verifyUpdateApkSignature(outFile)) {
                    outFile.delete();
                    call.reject("更新包签名与当前应用不一致，已拒绝安装");
                    return;
                }
                JSObject ret = new JSObject();
                ret.put("path", outFile.getAbsolutePath());
                ret.put("size", total);
                call.resolve(ret);
            } finally {
                response.close();
            }
        } catch (Exception e) {
            call.reject("下载更新失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null || path.isEmpty()) {
                call.reject("安装包路径为空");
                return;
            }
            File file = new File(path);
            if (!file.exists()) {
                call.reject("安装包不存在");
                return;
            }
            if (!verifyUpdateApkSignature(file)) {
                call.reject("安装包签名校验失败，已拒绝打开安装器");
                return;
            }
            if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settings);
                call.reject("请先允许PQ音乐安装未知应用，然后返回重试");
                return;
            }
            Uri uri = uriForFile(path);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("打开安装器失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void openFileByPath(PluginCall call) {
        try {
            String path = call.getString("path");
            if (path == null || path.isEmpty()) {
                call.reject("路径为空");
                return;
            }
            File file = new File(path);
            if (!file.exists()) {
                call.reject("文件不存在");
                return;
            }
            Uri uri = uriForFile(path);
            String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(path));
            if (mime == null) mime = "audio/*";
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("打开文件失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void updatePlaybackState(PluginCall call) {
        try {
            Intent intent = new Intent(getContext(), PlaybackService.class);
            intent.setAction(PlaybackService.ACTION_UPDATE);
            intent.putExtra("title", call.getString("title", "PQ音乐"));
            intent.putExtra("artist", call.getString("artist", ""));
            intent.putExtra("album", call.getString("album", ""));
            intent.putExtra("cover", call.getString("cover", ""));
            boolean playing = Boolean.TRUE.equals(call.getBoolean("isPlaying", false));
            intent.putExtra("isPlaying", playing);
            intent.putExtra("isFavorite", Boolean.TRUE.equals(call.getBoolean("isFavorite", false)));
            intent.putExtra("duration", call.getDouble("duration", 0.0).longValue());
            intent.putExtra("position", call.getDouble("position", 0.0).longValue());
            Double rateRaw = call.getDouble("rate", 1.0);
            intent.putExtra("rate", rateRaw == null ? 1.0f : rateRaw.floatValue());
            // 仅播放态才要求 5 秒内 startForeground；冷启动恢复“暂停态”时主线程首帧可能很慢，
            // 用 startForegroundService 会被系统判定超时（Context.startForegroundService() did not then call startForeground）而崩溃。
            if (Build.VERSION.SDK_INT >= 26 && playing) {
                getContext().startForegroundService(intent);
            } else {
                getContext().startService(intent);
            }
        } catch (Exception e) {
            call.reject("更新播放通知失败：" + e.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void updatePlaybackProgress(PluginCall call) {
        long position = call.getDouble("position", 0.0).longValue();
        boolean playing = Boolean.TRUE.equals(call.getBoolean("isPlaying", false));
        Double rateRaw = call.getDouble("rate", 1.0);
        float rate = rateRaw == null ? 1.0f : rateRaw.floatValue();
        // 服务已在运行时走同进程直写，完全避免高频 startService 触发后台启动限制与 AMS 唤醒
        if (PlaybackService.applyProgressFromPlugin(position, playing, rate)) {
            call.resolve();
            return;
        }
        try {
            Intent intent = new Intent(getContext(), PlaybackService.class);
            intent.setAction(PlaybackService.ACTION_PROGRESS);
            intent.putExtra("position", Math.max(0, position));
            intent.putExtra("isPlaying", playing);
            intent.putExtra("rate", rate);
            if (Build.VERSION.SDK_INT >= 26 && playing) {
                getContext().startForegroundService(intent);
            } else {
                getContext().startService(intent);
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void stopPlaybackService(PluginCall call) {
        try {
            PlaybackService.stopImmediately(getContext());
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    /** 查询本应用是否已加入系统“忽略电池优化”白名单（影响锁屏/后台长时播放稳定性）。 */
    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        boolean ignoring = true;
        boolean powerSave = false;
        try {
            Context ctx = getContext();
            if (ctx != null && Build.VERSION.SDK_INT >= 23) {
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    ignoring = pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
                    powerSave = pm.isPowerSaveMode();
                }
            }
        } catch (Exception e) {
            ignoring = false;
        }
        JSObject ret = new JSObject();
        ret.put("ignoring", ignoring);
        ret.put("powerSaveMode", powerSave);
        call.resolve(ret);
    }

    /** 弹出系统“忽略电池优化”授权确认框；无此入口的机型回退到系统电池优化列表页。 */
    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        try {
            final Activity activity = getActivity();
            final Context ctx = getContext();
            if (activity != null && ctx != null && Build.VERSION.SDK_INT >= 23) {
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null && !pm.isIgnoringBatteryOptimizations(ctx.getPackageName())) {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                    try {
                        activity.startActivity(intent);
                    } catch (Exception noDialog) {
                        Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                        activity.startActivity(fallback);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    /** 打开系统应用详情页：国产 ROM 若没有标准电池优化开关，可在这里把“省电策略”设为无限制。 */
    @PluginMethod
    public void openApplicationDetailsSettings(PluginCall call) {
        try {
            final Activity activity = getActivity();
            final Context ctx = getContext();
            if (activity != null && ctx != null) {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                activity.startActivity(intent);
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void setStatusBarTheme(PluginCall call) {
        try {
            String theme = call.getString("theme", "dark");
            final boolean light = "light".equals(theme);
            final int color = Color.parseColor(light ? "#f2f5f8" : "#080b10");
            final android.app.Activity activity = getActivity();
            if (activity == null) {
                call.resolve();
                return;
            }
            activity.runOnUiThread(() -> {
                Window window = activity.getWindow();
                window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                window.setStatusBarColor(color);
                window.setNavigationBarColor(color);
                View decor = window.getDecorView();
                decor.setBackgroundColor(color);
                int vis = decor.getSystemUiVisibility();
                if (light) {
                    vis |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                } else {
                    vis &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                }
                decor.setSystemUiVisibility(vis);
            });
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void webdavRequest(PluginCall call) {
        try {
            String url = call.getString("url");
            String method = call.getString("method", "GET");
            String body = call.getString("body");
            JSObject headers = call.getObject("headers");
            if (url == null || url.isEmpty()) {
                call.reject("WebDAV 地址为空");
                return;
            }
            Integer timeoutMsRaw = call.getInt("timeoutMs", 20000);
            int timeoutMs = timeoutMsRaw == null ? 20000 : Math.max(3000, Math.min(120000, timeoutMsRaw));
            int connectTimeoutMs = Math.min(15000, timeoutMs);
            int writeTimeoutMs = Math.min(30000, timeoutMs);
            OkHttpClient client = cloudTransferHttpClient.newBuilder()
                    .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
                    .readTimeout(timeoutMs, TimeUnit.MILLISECONDS)
                    .writeTimeout(writeTimeoutMs, TimeUnit.MILLISECONDS)
                    .build();
            Request.Builder rb = new Request.Builder().url(url);
            String contentType = "application/json; charset=utf-8";
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.getString(key);
                    if (value == null) continue;
                    if (key.equalsIgnoreCase("Content-Type")) contentType = value;
                    rb.header(key, value);
                }
            }
            RequestBody requestBody = null;
            if (body != null) {
                requestBody = RequestBody.create(MediaType.parse(contentType), body);
            }
            rb.method(method.toUpperCase(), requestBody);
            Response response = client.newCall(rb.build()).execute();
            String text = response.body() != null ? response.body().string() : "";
            int status = response.code();
            String etag = response.header("ETag");
            String lastModified = response.header("Last-Modified");
            String contentLength = response.header("Content-Length");
            String retryAfter = response.header("Retry-After");
            response.close();
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("text", text);
            ret.put("etag", etag != null ? etag : "");
            ret.put("lastModified", lastModified != null ? lastModified : "");
            ret.put("contentLength", contentLength != null ? contentLength : "");
            ret.put("retryAfter", retryAfter != null ? retryAfter : "");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("WebDAV 请求失败：" + e.getMessage());
        }
    }

    // ==================== 自建云端曲库：流式加密上传 / 断点续传下载 + AES-GCM 解密缓存 ====================

    private static final long CLOUD_AUDIO_CACHE_MAX_BYTES = 1536L * 1024L * 1024L;
    private static final ConcurrentHashMap<String, Object> cloudAudioLocks = new ConcurrentHashMap<>();

    private File cloudAudioCacheDir() {
        File dir = new File(getContext().getFilesDir(), "cloud-music-cache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private InputStream openCloudAudioSource(String path, String uriStr) throws IOException {
        if (path != null && !path.isEmpty()) {
            File f = new File(path);
            if (f.exists() && f.isFile() && f.canRead()) return new FileInputStream(f);
        }
        if (uriStr != null && !uriStr.isEmpty()) {
            Uri uri = Uri.parse(uriStr);
            InputStream in = null;
            if ("content".equalsIgnoreCase(uri.getScheme())) {
                in = getContext().getContentResolver().openInputStream(uri);
            } else if ("file".equalsIgnoreCase(uri.getScheme())) {
                File f = new File(uri.getPath() == null ? "" : uri.getPath());
                if (f.exists() && f.isFile()) in = new FileInputStream(f);
            } else {
                File f = new File(uriStr);
                if (f.exists() && f.isFile()) in = new FileInputStream(f);
            }
            if (in != null) return in;
        }
        throw new IOException("找不到可读取的本地音频文件");
    }

    @PluginMethod
    public void cloudHashAudioFile(final PluginCall call) {
        cloudTransferExecutor.execute(() -> cloudHashAudioFileInternal(call));
    }

    private void cloudHashAudioFileInternal(final PluginCall call) {
        InputStream in = null;
        try {
            String path = call.getString("path");
            String uri = call.getString("uri");
            in = openCloudAudioSource(path, uri);
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            long total = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                md.update(buf, 0, n);
                total += n;
            }
            byte[] digest = md.digest();
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
            JSObject ret = new JSObject();
            ret.put("sha256", sb.toString());
            ret.put("size", total);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("计算本地音频哈希失败：" + e.getMessage());
        } finally {
            if (in != null) {
                try { in.close(); } catch (Exception ignored) {}
            }
        }
    }

    private static String hexOf(byte[] bytes) {
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private static final OkHttpClient cloudTransferHttpClient = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(180, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .followRedirects(true)
            .followSslRedirects(true)
            .build();

    private OkHttpClient cloudHttpClient(long callTimeoutMs) {
        // 复用同一个连接池/Dispatcher，避免每次上传或下载都新建线程池与连接池造成卡顿和资源泄漏
        if (callTimeoutMs <= 0) return cloudTransferHttpClient;
        return cloudTransferHttpClient.newBuilder()
                .callTimeout(callTimeoutMs, TimeUnit.MILLISECONDS)
                .build();
    }

    @PluginMethod
    public void cloudUploadAudioFile(final PluginCall call) {
        cloudTransferExecutor.execute(() -> cloudUploadAudioFileInternal(call));
    }

    private void cloudUploadAudioFileInternal(final PluginCall call) {
        InputStream in = null;
        try {
            final String url = call.getString("url");
            final String sourcePath = call.getString("sourcePath");
            final String sourceUri = call.getString("sourceUri");
            final String keyB64 = call.getString("keyB64");
            final String ivB64 = call.getString("ivB64");
            final String mime = call.getString("mime", "application/octet-stream");
            final String requestId = call.getString("requestId", "");
            final Double expectedSizeObj = call.getDouble("expectedSize", 0.0);
            final long expectedSize = expectedSizeObj == null ? 0L : expectedSizeObj.longValue();
            JSObject headers = call.getObject("headers");
            if (url == null || url.isEmpty()) {
                call.reject("云端上传地址为空");
                return;
            }
            if (keyB64 == null || ivB64 == null) {
                call.reject("缺少云端音频加密参数");
                return;
            }
            final byte[] key = Base64.decode(keyB64, Base64.DEFAULT);
            final byte[] iv = Base64.decode(ivB64, Base64.DEFAULT);
            if (key.length != 32 || iv.length != 12) {
                call.reject("云端音频加密参数无效");
                return;
            }
            if (expectedSize <= 0) {
                call.reject("缺少音频大小，无法流式加密上传");
                return;
            }
            final long contentLength = expectedSize + 16L;
            final MediaType mediaType = MediaType.parse(mime == null || mime.isEmpty() ? "application/octet-stream" : mime);

            RequestBody body = new RequestBody() {
                @Override
                public MediaType contentType() {
                    return mediaType;
                }

                @Override
                public long contentLength() {
                    return contentLength;
                }

                @Override
                public void writeTo(BufferedSink sink) throws IOException {
                    InputStream stream = null;
                    long total = 0;
                    long lastProgressAt = 0L;
                    try {
                        stream = openCloudAudioSource(sourcePath, sourceUri);
                        emitCloudUploadProgress(requestId, 0L, expectedSize);
                        // OkHttp 在连接失败时可能重试 writeTo，每次都必须使用全新的 Cipher 状态
                        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
                        byte[] buf = new byte[64 * 1024];
                        byte[] outBuf = new byte[64 * 1024 + 64];
                        int n;
                        while ((n = stream.read(buf)) > 0) {
                            int outLen = cipher.update(buf, 0, n, outBuf, 0);
                            if (outLen > 0) sink.write(outBuf, 0, outLen);
                            total += n;
                            long now = System.currentTimeMillis();
                            if (total >= expectedSize || now - lastProgressAt >= 240L) {
                                lastProgressAt = now;
                                emitCloudUploadProgress(requestId, total, expectedSize);
                            }
                        }
                        if (total != expectedSize) {
                            throw new IOException("本地音频在上传过程中发生变化（大小不一致）");
                        }
                        byte[] tail = cipher.doFinal();
                        if (tail != null && tail.length > 0) sink.write(tail);
                        sink.flush();
                        emitCloudUploadProgress(requestId, total, expectedSize);
                    } catch (java.security.GeneralSecurityException e) {
                        throw new IOException("本地音频加密失败: " + e.getMessage());
                    } finally {
                        if (stream != null) {
                            try { stream.close(); } catch (Exception ignored) {}
                        }
                    }
                }
            };

            Request.Builder rb = new Request.Builder().url(url).put(body);
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    String v = headers.getString(k);
                    if (v == null) continue;
                    if (k.equalsIgnoreCase("Content-Type") || k.equalsIgnoreCase("Content-Length")) continue;
                    rb.header(k, v);
                }
            }
            OkHttpClient client = cloudHttpClient(0);
            okhttp3.Call httpCall = client.newCall(rb.build());
            if (requestId != null && !requestId.isEmpty()) cloudUploadCalls.put(requestId, httpCall);
            Response response = null;
            try {
                response = httpCall.execute();
            } catch (Exception execErr) {
                if (httpCall.isCanceled()) {
                    call.reject("上传已取消");
                    return;
                }
                throw execErr;
            } finally {
                if (requestId != null && !requestId.isEmpty()) cloudUploadCalls.remove(requestId, httpCall);
            }
            int status = response.code();
            String etag = response.header("ETag");
            String errText = "";
            if (status < 200 || status >= 300) {
                try {
                    if (response.body() != null) errText = response.body().string();
                } catch (Exception ignored) {}
                if (errText.length() > 200) errText = errText.substring(0, 200);
            }
            response.close();
            if (status == 401 || status == 403) {
                call.reject("云端曲库写入凭据无效或无写入权限");
                return;
            }
            JSObject ret = new JSObject();
            ret.put("status", status);
            ret.put("etag", etag != null ? etag : "");
            ret.put("plainSize", expectedSize);
            ret.put("encryptedSize", contentLength);
            ret.put("errorText", errText);
            call.resolve(ret);
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "" : e.getMessage();
            if (msg.toLowerCase().contains("cancel") || msg.contains("取消")) {
                call.reject("上传已取消");
            } else {
                call.reject("云端音频上传失败：" + e.getMessage());
            }
        } finally {
            if (in != null) {
                try { in.close(); } catch (Exception ignored) {}
            }
        }
    }

    @PluginMethod
    public void cloudCancelUpload(PluginCall call) {
        boolean cancelled = false;
        try {
            String requestId = call.getString("requestId");
            if (requestId != null && !requestId.isEmpty()) {
                okhttp3.Call active = cloudUploadCalls.get(requestId);
                if (active != null) {
                    active.cancel();
                    cancelled = true;
                }
            }
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("cancelled", cancelled);
        call.resolve(ret);
    }

    private void pruneCloudAudioCache(File dir, String keepHash) {
        try {
            File[] files = dir.listFiles();
            if (files == null) return;
            List<File> audios = new ArrayList<>();
            long total = 0;
            for (File f : files) {
                if (!f.isFile()) continue;
                String name = f.getName();
                if (name.endsWith(".part") || name.endsWith(".tmp") || name.endsWith(".ok")) continue;
                if (keepHash != null && name.startsWith(keepHash + ".")) {
                    total += f.length();
                    continue;
                }
                audios.add(f);
                total += f.length();
            }
            if (total <= CLOUD_AUDIO_CACHE_MAX_BYTES) return;
            audios.sort((a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            for (File f : audios) {
                if (total <= CLOUD_AUDIO_CACHE_MAX_BYTES) break;
                long len = f.length();
                String name = f.getName();
                int dot = name.lastIndexOf('.');
                String base = dot > 0 ? name.substring(0, dot) : name;
                if (f.delete()) {
                    total -= len;
                    File marker = new File(dir, base + ".ok");
                    if (marker.exists()) marker.delete();
                }
            }
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void cloudDownloadAudioFile(final PluginCall call) {
        cloudTransferExecutor.execute(() -> cloudDownloadAudioFileInternal(call));
    }

    private void cloudDownloadAudioFileInternal(final PluginCall call) {
        try {
            final String url = call.getString("url");
            final String keyB64 = call.getString("keyB64");
            final String ivB64 = call.getString("ivB64");
            final String contentHash = call.getString("contentHash");
            final String extRaw = call.getString("ext", "mp3");
            final Double encSizeObj = call.getDouble("encSize", 0.0);
            final Double plainSizeObj = call.getDouble("plainSize", 0.0);
            final long encSize = encSizeObj == null ? 0L : encSizeObj.longValue();
            final long plainSize = plainSizeObj == null ? 0L : plainSizeObj.longValue();
            JSObject headers = call.getObject("headers");
            if (url == null || url.isEmpty() || keyB64 == null || ivB64 == null || contentHash == null) {
                call.reject("云端音频下载参数不完整");
                return;
            }
            if (!contentHash.matches("^[a-f0-9]{64}$")) {
                call.reject("云端音频内容哈希无效");
                return;
            }
            if (encSize <= 16 || plainSize <= 0 || encSize != plainSize + 16) {
                call.reject("云端音频大小参数无效");
                return;
            }
            String ext = extRaw == null ? "mp3" : extRaw.toLowerCase().replaceAll("[^a-z0-9]", "");
            if (ext.isEmpty() || ext.length() > 6) ext = "mp3";
            byte[] key = Base64.decode(keyB64, Base64.DEFAULT);
            byte[] iv = Base64.decode(ivB64, Base64.DEFAULT);
            if (key.length != 32 || iv.length != 12) {
                call.reject("云端音频解密参数无效");
                return;
            }
            File dir = cloudAudioCacheDir();
            final File finalFile = new File(dir, contentHash + "." + ext);
            final File marker = new File(dir, contentHash + ".ok");
            Object lock = cloudAudioLocks.computeIfAbsent(contentHash, k -> new Object());
            synchronized (lock) {
                if (finalFile.exists() && marker.exists() && finalFile.length() == plainSize) {
                    finalFile.setLastModified(System.currentTimeMillis());
                    JSObject cachedRet = new JSObject();
                    cachedRet.put("path", finalFile.getAbsolutePath());
                    cachedRet.put("size", plainSize);
                    cachedRet.put("cached", true);
                    call.resolve(cachedRet);
                    return;
                }
                final File partFile = new File(dir, contentHash + "." + ext + ".part");
                final File tmpFile = new File(dir, contentHash + "." + ext + ".tmp");
                Exception lastErr = null;
                boolean downloaded = false;
                for (int attempt = 0; attempt < 3 && !downloaded; attempt++) {
                    try {
                        long existing = partFile.exists() ? partFile.length() : 0L;
                        if (existing > encSize) {
                            //noinspection ResultOfMethodCallIgnored
                            partFile.delete();
                            existing = 0L;
                        }
                        if (existing == encSize) {
                            downloaded = true;
                            break;
                        }
                        Request.Builder rb = new Request.Builder().url(url);
                        if (headers != null) {
                            Iterator<String> keys = headers.keys();
                            while (keys.hasNext()) {
                                String k = keys.next();
                                String v = headers.getString(k);
                                if (v != null) rb.header(k, v);
                            }
                        }
                        if (existing > 0) rb.header("Range", "bytes=" + existing + "-");
                        Response response = cloudHttpClient(0).newCall(rb.build()).execute();
                        int status = response.code();
                        if (status == 404) {
                            response.close();
                            throw new IOException("云端音频对象不存在（可能已被管理员删除）");
                        }
                        if (status == 401 || status == 403) {
                            response.close();
                            throw new IOException("云端曲库读取凭据失效，请重新登录");
                        }
                        if (status == 416) {
                            response.close();
                            if (partFile.exists() && partFile.length() == encSize) {
                                downloaded = true;
                                break;
                            }
                            //noinspection ResultOfMethodCallIgnored
                            partFile.delete();
                            throw new IOException("断点续传范围无效，正在重试");
                        }
                        if (status != 200 && status != 206) {
                            response.close();
                            throw new IOException("HTTP " + status);
                        }
                        boolean append = status == 206 && existing > 0 && partFile.exists();
                        FileOutputStream fos = new FileOutputStream(partFile, append);
                        try {
                            if (response.body() != null) {
                                InputStream bodyIn = response.body().byteStream();
                                byte[] buf = new byte[64 * 1024];
                                int n;
                                while ((n = bodyIn.read(buf)) > 0) fos.write(buf, 0, n);
                            }
                            fos.flush();
                        } finally {
                            try { fos.close(); } catch (Exception ignored) {}
                            response.close();
                        }
                        if (partFile.length() == encSize) downloaded = true;
                        else throw new IOException("云端音频下载未完整（" + partFile.length() + "/" + encSize + "）");
                    } catch (Exception e) {
                        lastErr = e;
                        if (e.getMessage() != null && (e.getMessage().contains("凭据") || e.getMessage().contains("不存在"))) break;
                        if (attempt < 2) {
                            try { Thread.sleep(500L * (attempt + 1)); } catch (InterruptedException ignored) {}
                        }
                    }
                }
                if (!downloaded) {
                    throw new IOException(lastErr != null ? lastErr.getMessage() : "云端音频下载失败");
                }
                // AES-GCM 流式解密 + 同步校验明文 SHA-256，全部通过后才原子落盘
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                long plainTotal = 0;
                try (InputStream encIn = new FileInputStream(partFile); OutputStream out = new FileOutputStream(tmpFile, false)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = encIn.read(buf)) > 0) {
                        byte[] plain = cipher.update(buf, 0, n);
                        if (plain != null && plain.length > 0) {
                            out.write(plain);
                            md.update(plain);
                            plainTotal += plain.length;
                        }
                    }
                    byte[] tail = cipher.doFinal();
                    if (tail != null && tail.length > 0) {
                        out.write(tail);
                        md.update(tail);
                        plainTotal += tail.length;
                    }
                    out.flush();
                }
                String actualHash = hexOf(md.digest());
                if (!contentHash.equals(actualHash) || plainTotal != plainSize) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new IOException("云端音频完整性校验失败，请重试");
                }
                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!tmpFile.renameTo(finalFile)) {
                    try (InputStream tin = new FileInputStream(tmpFile); OutputStream fout = new FileOutputStream(finalFile, false)) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = tin.read(buf)) > 0) fout.write(buf, 0, n);
                        fout.flush();
                    }
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                try (FileOutputStream markerOut = new FileOutputStream(marker, false)) {
                    markerOut.write(contentHash.getBytes(StandardCharsets.UTF_8));
                }
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
                finalFile.setLastModified(System.currentTimeMillis());
                pruneCloudAudioCache(dir, contentHash);
                JSObject ret = new JSObject();
                ret.put("path", finalFile.getAbsolutePath());
                ret.put("size", plainSize);
                ret.put("cached", false);
                call.resolve(ret);
            }
        } catch (Exception e) {
            call.reject("云端音频下载失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void cloudAudioCacheStats(PluginCall call) {
        try {
            File dir = cloudAudioCacheDir();
            File[] files = dir.listFiles();
            long bytes = 0;
            int count = 0;
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile()) continue;
                    String name = f.getName();
                    if (name.endsWith(".part") || name.endsWith(".tmp") || name.endsWith(".ok")) continue;
                    bytes += f.length();
                    count++;
                }
            }
            JSObject ret = new JSObject();
            ret.put("count", count);
            ret.put("bytes", bytes);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取云端音频缓存信息失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void clearCloudAudioCache(PluginCall call) {
        try {
            File dir = cloudAudioCacheDir();
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.isFile()) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("清理云端音频缓存失败：" + e.getMessage());
        }
    }

    private File coverCacheDir() {
        File dir = new File(getContext().getFilesDir(), "cover-cache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static String sha256Hex(String input) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private static String sniffImageMime(byte[] bytes, String fallback) {
        if (bytes.length >= 3 && (bytes[0] & 0xff) == 0xff && (bytes[1] & 0xff) == 0xd8 && (bytes[2] & 0xff) == 0xff) {
            return "image/jpeg";
        }
        if (bytes.length >= 8 && (bytes[0] & 0xff) == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4e && bytes[3] == 0x47) {
            return "image/png";
        }
        if (bytes.length >= 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') {
            return "image/webp";
        }
        if (bytes.length >= 6 && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == '8') {
            return "image/gif";
        }
        String fb = fallback == null ? "" : fallback.toLowerCase();
        if (fb.contains("png")) return "image/png";
        if (fb.contains("webp")) return "image/webp";
        if (fb.contains("gif")) return "image/gif";
        return "image/jpeg";
    }

    private static String extForImageMime(String mime) {
        if ("image/png".equals(mime)) return "png";
        if ("image/webp".equals(mime)) return "webp";
        if ("image/gif".equals(mime)) return "gif";
        return "jpg";
    }

    @PluginMethod
    public void cacheCover(PluginCall call) {
        try {
            String key = call.getString("key");
            if (key == null || key.trim().isEmpty()) {
                call.reject("缺少封面缓存键");
                return;
            }
            String dataBase64 = call.getString("dataBase64");
            String url = call.getString("url");
            String declaredMime = call.getString("mime", "image/jpeg");
            byte[] bytes;
            if (dataBase64 != null && !dataBase64.isEmpty()) {
                bytes = Base64.decode(dataBase64, Base64.DEFAULT);
            } else if (url != null && !url.isEmpty()) {
                OkHttpClient client = new OkHttpClient.Builder()
                        .connectTimeout(12, TimeUnit.SECONDS)
                        .readTimeout(20, TimeUnit.SECONDS)
                        .followRedirects(true)
                        .followSslRedirects(true)
                        .build();
                Request.Builder rb = new Request.Builder()
                        .url(url)
                        .header("User-Agent", UA)
                        .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
                try {
                    String host = Uri.parse(url).getHost();
                    if (host != null) {
                        String h = host.toLowerCase();
                        if (h.endsWith("126.net")) rb.header("Referer", "https://music.163.com/");
                        else if (h.contains("joox.com")) rb.header("Referer", "https://www.joox.com/");
                        else if (h.contains("kuwo.cn")) rb.header("Referer", "https://www.kuwo.cn/");
                        else if (h.contains("kugou.com")) rb.header("Referer", "https://www.kugou.com/");
                        else if (h.contains("gtimg.cn") || h.endsWith("qq.com")) rb.header("Referer", "https://y.qq.com/");
                    }
                } catch (Exception ignored) {
                }
                Response response = client.newCall(rb.build()).execute();
                if (!response.isSuccessful() || response.body() == null) {
                    int code = response.code();
                    response.close();
                    call.reject("封面下载失败 (" + code + ")");
                    return;
                }
                InputStream input = response.body().byteStream();
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                int total = 0;
                while ((n = input.read(buf)) > 0) {
                    total += n;
                    if (total > 8 * 1024 * 1024) {
                        input.close();
                        response.close();
                        call.reject("封面文件过大");
                        return;
                    }
                    bos.write(buf, 0, n);
                }
                input.close();
                response.close();
                bytes = bos.toByteArray();
            } else {
                call.reject("缺少封面地址");
                return;
            }
            if (bytes.length == 0 || bytes.length > 8 * 1024 * 1024) {
                call.reject("封面数据无效或过大");
                return;
            }
            String mime = sniffImageMime(bytes, declaredMime);
            String ext = extForImageMime(mime);
            File dir = coverCacheDir();
            String hash = sha256Hex(key.trim()).substring(0, 32);
            File[] existing = dir.listFiles();
            if (existing != null) {
                for (File f : existing) {
                    if (f.getName().startsWith(hash + ".")) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
            File target = new File(dir, hash + "." + ext);
            File tmp = new File(dir, hash + "." + ext + ".tmp");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(bytes);
            fos.flush();
            try {
                fos.getFD().sync();
            } catch (Exception ignored) {
            }
            fos.close();
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            if (!tmp.renameTo(target)) {
                FileOutputStream copy = new FileOutputStream(target);
                copy.write(bytes);
                copy.close();
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", target.getAbsolutePath());
            ret.put("bytes", target.length());
            ret.put("mime", mime);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("封面缓存失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void deleteCachedCover(PluginCall call) {
        try {
            File dir = coverCacheDir().getCanonicalFile();
            String filePath = call.getString("filePath");
            String key = call.getString("key");
            boolean deleted = false;
            if (filePath != null && !filePath.isEmpty()) {
                try {
                    File target = new File(filePath).getCanonicalFile();
                    if (target.getPath().startsWith(dir.getPath() + File.separator) && target.isFile()) {
                        deleted = target.delete();
                    }
                } catch (Exception ignored) {
                }
            }
            if (key != null && !key.isEmpty()) {
                String prefix = sha256Hex(key.trim()).substring(0, 32) + ".";
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (f.getName().startsWith(prefix) && f.delete()) deleted = true;
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("deleted", deleted);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("删除封面缓存失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void coverCacheStats(PluginCall call) {
        int count = 0;
        long bytes = 0;
        try {
            File dir = coverCacheDir();
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.isFile() && !f.getName().endsWith(".tmp")) {
                        count++;
                        bytes += f.length();
                    }
                }
            }
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("count", count);
        ret.put("bytes", bytes);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearCoverCache(PluginCall call) {
        try {
            File dir = coverCacheDir();
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    try {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    } catch (Exception ignored) {
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("清除封面缓存失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void probeAudio(PluginCall call) {
        try {
            String url = call.getString("url");
            if (url == null || url.isEmpty()) {
                call.reject("地址为空");
                return;
            }
            JSObject headers = call.getObject("headers");
            OkHttpClient client = new OkHttpClient.Builder()
                    .connectTimeout(8, TimeUnit.SECONDS)
                    .readTimeout(10, TimeUnit.SECONDS)
                    .followRedirects(true)
                    .followSslRedirects(true)
                    .build();
            Request.Builder rb = new Request.Builder()
                    .url(url)
                    .header("User-Agent", UA)
                    .header("Range", "bytes=0-131071");
            if (headers != null) {
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.getString(key);
                    if (value != null) rb.header(key, value);
                }
            }
            Response response = client.newCall(rb.build()).execute();
            byte[] bytes = new byte[0];
            if (response.body() != null) {
                InputStream input = response.body().byteStream();
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                int total = 0;
                while ((n = input.read(buf)) > 0 && total < 131072) {
                    int take = Math.min(n, 131072 - total);
                    bos.write(buf, 0, take);
                    total += take;
                }
                input.close();
                bytes = bos.toByteArray();
            }
            JSObject ret = new JSObject();
            ret.put("status", response.code());
            ret.put("contentType", response.header("Content-Type", ""));
            ret.put("contentLength", response.header("Content-Length", ""));
            ret.put("contentRange", response.header("Content-Range", ""));
            ret.put("bytesBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
            response.close();
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("音频探测失败：" + e.getMessage());
        }
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        try {
            String url = call.getString("url");
            String filePath = call.getString("filePath");
            String base64 = call.getString("base64");
            String mime = call.getString("mime");
            String fileName = call.getString("fileName", "pulque-cover");
            byte[] bytes = null;
            if (base64 != null && !base64.isEmpty()) {
                String raw = base64;
                int comma = raw.indexOf(',');
                if (raw.startsWith("data:") && comma > 0) raw = raw.substring(comma + 1);
                bytes = Base64.decode(raw, Base64.DEFAULT);
            } else if (filePath != null && !filePath.isEmpty()) {
                File file = new File(filePath);
                if (!file.exists() || !file.isFile()) {
                    call.reject("封面文件不存在");
                    return;
                }
                bytes = readAllBytes(file);
            } else if (url != null && !url.isEmpty()) {
                bytes = fetchImageBytes(url);
            }
            if (bytes == null || bytes.length == 0) {
                call.reject("无法获取歌曲封面");
                return;
            }
            if (mime == null || mime.isEmpty() || !mime.startsWith("image/")) {
                mime = guessImageMime(bytes);
            }
            String ext = mime.contains("png") ? ".png" : mime.contains("webp") ? ".webp" : ".jpg";
            String safeName = fileName.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
            if (safeName.isEmpty()) safeName = "pulque-cover";
            String lower = safeName.toLowerCase();
            if (!lower.endsWith(".jpg") && !lower.endsWith(".jpeg") && !lower.endsWith(".png") && !lower.endsWith(".webp")) {
                safeName += ext;
            }
            String savedPath = saveImageToGallery(bytes, safeName, mime);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("path", savedPath);
            ret.put("size", bytes.length);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("保存封面失败：" + e.getMessage());
        }
    }

    private String guessImageMime(byte[] bytes) {
        if (bytes.length >= 3 && (bytes[0] & 0xff) == 0xff && (bytes[1] & 0xff) == 0xd8) return "image/jpeg";
        if (bytes.length >= 8 && (bytes[0] & 0xff) == 0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G') return "image/png";
        if (bytes.length >= 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') return "image/webp";
        return "image/jpeg";
    }

    private byte[] fetchImageBytes(String url) {
        try {
            OkHttpClient client = new OkHttpClient.Builder()
                    .connectTimeout(8, TimeUnit.SECONDS)
                    .readTimeout(12, TimeUnit.SECONDS)
                    .followRedirects(true)
                    .followSslRedirects(true)
                    .build();
            Request request = new Request.Builder()
                    .url(url)
                    .header("User-Agent", UA)
                    .header("Referer", "https://music.163.com/")
                    .header("Accept", "image/*,*/*")
                    .build();
            Response response = client.newCall(request).execute();
            if (!response.isSuccessful() || response.body() == null) {
                response.close();
                return null;
            }
            byte[] data = response.body().bytes();
            response.close();
            return data;
        } catch (Exception e) {
            return null;
        }
    }

    private String saveImageToGallery(byte[] bytes, String fileName, String mime) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
            values.put(MediaStore.Images.Media.MIME_TYPE, mime);
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/PQ音乐");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            Uri uri = getContext().getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new Exception("无法创建相册文件");
            OutputStream os = getContext().getContentResolver().openOutputStream(uri);
            if (os == null) throw new Exception("无法写入相册文件");
            os.write(bytes);
            os.flush();
            os.close();
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            getContext().getContentResolver().update(uri, values, null, null);
            return Environment.DIRECTORY_PICTURES + "/PQ音乐/" + fileName;
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "PQ音乐");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建相册目录");
        File out = new File(dir, fileName);
        FileOutputStream fos = new FileOutputStream(out);
        fos.write(bytes);
        fos.flush();
        fos.close();
        MediaScannerConnection.scanFile(getContext(), new String[]{out.getAbsolutePath()}, new String[]{mime}, null);
        return out.getAbsolutePath();
    }

    @PluginMethod
    public void embedTags(PluginCall call) {
        try {
            String path = call.getString("path");
            String title = call.getString("title", "");
            String artist = call.getString("artist", "");
            String album = call.getString("album", "");
            String coverUrl = call.getString("coverUrl", "");
            String lyric = call.getString("lyric", "");
            if (path == null || path.isEmpty()) {
                call.reject("路径为空");
                return;
            }
            File file = new File(path);
            if (!file.exists() || !file.isFile()) {
                call.reject("音频文件不存在");
                return;
            }
            String lowerName = file.getName().toLowerCase();
            boolean isM4a = lowerName.endsWith(".m4a") || lowerName.endsWith(".mp4");
            if (!lowerName.endsWith(".mp3") && !isM4a) {
                call.reject("当前仅支持 MP3 / M4A 写入封面与歌词标签");
                return;
            }
            if (!file.canWrite()) {
                call.reject("没有文件写入权限，请授予所有文件访问权限");
                return;
            }
            byte[] cover = null;
            if (coverUrl != null && !coverUrl.isEmpty()) {
                cover = fetchBytes(coverUrl);
            }
            boolean hasCover = cover != null && cover.length > 0;
            boolean hasLyric = lyric != null && !lyric.isEmpty();
            if (isM4a) {
                writeM4aTags(file, title, artist, album, cover, lyric);
                try {
                    MediaScannerConnection.scanFile(getContext(), new String[]{file.getAbsolutePath()}, new String[]{mimeFromFileName(file.getName())}, null);
                } catch (Exception ignored) {
                }
            } else {
                ByteArrayOutputStream frames = new ByteArrayOutputStream();
                if (title != null && !title.isEmpty()) writeTextFrame(frames, "TIT2", title);
                if (artist != null && !artist.isEmpty()) writeTextFrame(frames, "TPE1", artist);
                if (album != null && !album.isEmpty()) writeTextFrame(frames, "TALB", album);
                if (hasCover) writeApicFrame(frames, cover);
                if (hasLyric) writeUsltFrame(frames, lyric);
                byte[] frameBytes = frames.toByteArray();
                byte[] original = readAllBytes(file);
                int audioStart = 0;
                if (original.length > 10 && original[0] == 'I' && original[1] == 'D' && original[2] == '3') {
                    int size = ((original[6] & 0x7f) << 21) | ((original[7] & 0x7f) << 14) | ((original[8] & 0x7f) << 7) | (original[9] & 0x7f);
                    audioStart = 10 + size;
                    if ((original[5] & 0x10) != 0) audioStart += 10;
                    if (audioStart > original.length) audioStart = original.length;
                }
                File tmp = new File(file.getParentFile(), file.getName() + ".pulque-tmp");
                FileOutputStream fos = new FileOutputStream(tmp);
                fos.write(new byte[]{'I', 'D', '3', 3, 0, 0});
                int len = frameBytes.length;
                fos.write(new byte[]{(byte) ((len >> 21) & 0x7f), (byte) ((len >> 14) & 0x7f), (byte) ((len >> 7) & 0x7f), (byte) (len & 0x7f)});
                fos.write(frameBytes);
                fos.write(original, audioStart, original.length - audioStart);
                fos.flush();
                fos.close();
                File backup = new File(file.getParentFile(), file.getName() + ".pulque-bak");
                if (backup.exists()) backup.delete();
                if (!file.renameTo(backup)) {
                    tmp.delete();
                    call.reject("无法替换原文件");
                    return;
                }
                if (!tmp.renameTo(file)) {
                    backup.renameTo(file);
                    tmp.delete();
                    call.reject("无法写入新文件");
                    return;
                }
                backup.delete();
                // 通知媒体库重新读取刚写入的 ID3 标签，避免 MediaStore 继续缓存旧歌手/乱码
                try {
                    MediaScannerConnection.scanFile(getContext(), new String[]{file.getAbsolutePath()}, new String[]{"audio/mpeg"}, null);
                } catch (Exception ignored) {
                }
            }
            JSObject ret = new JSObject();
            ret.put("cover", hasCover);
            ret.put("lyric", hasLyric);
            ret.put("tagged", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("写入标签失败：" + e.getMessage());
        }
    }

    // ===================== 听感音效（Android AudioFx，全局混音会话 0） =====================
    private static Equalizer pqEqualizer;
    private static BassBoost pqBassBoost;
    private static Virtualizer pqVirtualizer;
    private static PresetReverb pqPresetReverb;
    private static String pqAudioEffectPreset = "off";

    private static void releaseAudioFx() {
        try { if (pqEqualizer != null) { pqEqualizer.setEnabled(false); pqEqualizer.release(); } } catch (Exception ignored) {}
        try { if (pqBassBoost != null) { pqBassBoost.setEnabled(false); pqBassBoost.release(); } } catch (Exception ignored) {}
        try { if (pqVirtualizer != null) { pqVirtualizer.setEnabled(false); pqVirtualizer.release(); } } catch (Exception ignored) {}
        try { if (pqPresetReverb != null) { pqPresetReverb.setEnabled(false); pqPresetReverb.release(); } } catch (Exception ignored) {}
        pqEqualizer = null; pqBassBoost = null; pqVirtualizer = null; pqPresetReverb = null;
    }

    /** 五段锚点增益（dB）：80Hz / 250Hz / 1kHz / 3.5kHz / 9kHz，与桌面端 WebAudio 预设保持一致 */
    private static float[] effectAnchorGains(String preset) {
        switch (preset) {
            case "vocal": return new float[]{-2.5f, -2f, 0.5f, 3.5f, 2.5f};
            case "bass": return new float[]{7f, 3f, 0f, -0.5f, 1.5f};
            case "live": return new float[]{2.5f, 0.5f, 1.2f, 2f, 1.5f};
            case "rock": return new float[]{4f, 2f, -1.5f, 2.5f, 3.5f};
            case "classical": return new float[]{2f, 0f, 0.5f, 1.5f, 2.5f};
            case "electronic": return new float[]{5.5f, 1.5f, -1f, 1f, 4f};
            case "pop": return new float[]{1.5f, -1f, 2.5f, 1.5f, 1f};
            default: return new float[]{0f, 0f, 0f, 0f, 0f};
        }
    }

    private static float effectBassStrength(String preset) {
        switch (preset) {
            case "bass": return 760f;
            case "electronic": return 520f;
            case "rock": return 380f;
            case "live": return 160f;
            case "pop": return 160f;
            case "classical": return 100f;
            default: return 0f;
        }
    }

    private static float interpolateGain(float[] anchors, float freqHz) {
        float[] freqs = new float[]{80f, 250f, 1000f, 3500f, 9000f};
        if (freqHz <= freqs[0]) return anchors[0];
        if (freqHz >= freqs[freqs.length - 1]) return anchors[anchors.length - 1];
        for (int i = 0; i < freqs.length - 1; i++) {
            if (freqHz <= freqs[i + 1]) {
                float t = (freqHz - freqs[i]) / (freqs[i + 1] - freqs[i]);
                return anchors[i] + (anchors[i + 1] - anchors[i]) * t;
            }
        }
        return 0f;
    }

    @PluginMethod
    public void setAudioEffect(PluginCall call) {
        String preset = call.getString("preset", "off");
        if (preset == null) preset = "off";
        boolean off = "off".equals(preset) || "".equals(preset);
        boolean anySupported = false;
        boolean eqOk = false;
        try {
            if (off) {
                releaseAudioFx();
                pqAudioEffectPreset = "off";
                JSObject ret = new JSObject();
                ret.put("supported", true);
                ret.put("preset", "off");
                call.resolve(ret);
                return;
            }
            // 复用已有 AudioFx 实例，避免每次切换都重新占用系统音效通道
            if (pqEqualizer == null) {
                try { pqEqualizer = new Equalizer(0, 0); } catch (Exception ignored) { pqEqualizer = null; }
            }
            if (pqEqualizer != null) {
                try {
                    short[] bandRange = pqEqualizer.getBandLevelRange();
                    short minLevel = bandRange != null && bandRange.length >= 2 ? bandRange[0] : (short) -1500;
                    short maxLevel = bandRange != null && bandRange.length >= 2 ? bandRange[1] : (short) 1500;
                    float[] anchors = effectAnchorGains(preset);
                    short bands = pqEqualizer.getNumberOfBands();
                    for (short b = 0; b < bands; b++) {
                        int centerMilliHz = pqEqualizer.getCenterFreq(b);
                        float freqHz = centerMilliHz / 1000f;
                        float db = interpolateGain(anchors, freqHz);
                        int milliBel = Math.round(db * 100f);
                        short level = (short) Math.max(minLevel, Math.min(maxLevel, milliBel));
                        pqEqualizer.setBandLevel(b, level);
                    }
                    pqEqualizer.setEnabled(true);
                    eqOk = true;
                    anySupported = true;
                } catch (Exception ignored) {
                    try { pqEqualizer.release(); } catch (Exception ignored2) {}
                    pqEqualizer = null;
                }
            }
            float bass = effectBassStrength(preset);
            try {
                if (pqBassBoost == null) pqBassBoost = new BassBoost(0, 0);
                if (bass > 0) {
                    short[] strengthRange = pqBassBoost.getStrengthSupported() ? new short[]{0, 1000} : null;
                    if (strengthRange != null) {
                        pqBassBoost.setStrength((short) Math.max(0, Math.min(1000, Math.round(bass))));
                        pqBassBoost.setEnabled(true);
                        anySupported = true;
                    }
                } else {
                    pqBassBoost.setEnabled(false);
                }
            } catch (Exception ignored) {
                if (pqBassBoost != null) { try { pqBassBoost.release(); } catch (Exception ignored2) {} pqBassBoost = null; }
            }
            boolean live = "live".equals(preset);
            try {
                if (pqVirtualizer == null) pqVirtualizer = new Virtualizer(0, 0);
                if (live && pqVirtualizer.getStrengthSupported()) {
                    pqVirtualizer.setStrength((short) 620);
                    pqVirtualizer.setEnabled(true);
                    anySupported = true;
                } else {
                    pqVirtualizer.setEnabled(false);
                }
            } catch (Exception ignored) {
                if (pqVirtualizer != null) { try { pqVirtualizer.release(); } catch (Exception ignored2) {} pqVirtualizer = null; }
            }
            try {
                if (pqPresetReverb == null) pqPresetReverb = new PresetReverb(0, 0);
                if (live) {
                    pqPresetReverb.setPreset(PresetReverb.PRESET_LARGEROOM);
                    pqPresetReverb.setEnabled(true);
                    anySupported = true;
                } else {
                    pqPresetReverb.setEnabled(false);
                }
            } catch (Exception ignored) {
                if (pqPresetReverb != null) { try { pqPresetReverb.release(); } catch (Exception ignored2) {} pqPresetReverb = null; }
            }
            pqAudioEffectPreset = preset;
            JSObject ret = new JSObject();
            ret.put("supported", anySupported);
            ret.put("preset", preset);
            ret.put("eq", eqOk);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("supported", anySupported);
            ret.put("preset", preset);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }

    private byte[] fetchBytes(String url) {
        try {
            OkHttpClient client = new OkHttpClient.Builder()
                    .connectTimeout(5, TimeUnit.SECONDS)
                    .readTimeout(8, TimeUnit.SECONDS)
                    .build();
            Request request = new Request.Builder().url(url).header("User-Agent", UA).build();
            Response response = client.newCall(request).execute();
            if (!response.isSuccessful() || response.body() == null) {
                response.close();
                return null;
            }
            byte[] data = response.body().bytes();
            response.close();
            return data;
        } catch (Exception e) {
            return null;
        }
    }

    private byte[] readAllBytes(File file) throws Exception {
        FileInputStream fis = new FileInputStream(file);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = fis.read(buf)) > 0) bos.write(buf, 0, n);
        fis.close();
        return bos.toByteArray();
    }

    private void writeFrame(ByteArrayOutputStream out, String id, byte[] payload) throws Exception {
        out.write(id.getBytes(StandardCharsets.ISO_8859_1));
        int size = payload.length;
        out.write((size >> 24) & 0xff);
        out.write((size >> 16) & 0xff);
        out.write((size >> 8) & 0xff);
        out.write(size & 0xff);
        out.write(0);
        out.write(0);
        out.write(payload);
    }

    private byte[] utf16Payload(String text) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        b.write(0x01);
        b.write(0xFF);
        b.write(0xFE);
        b.write(text.getBytes(StandardCharsets.UTF_16LE));
        return b.toByteArray();
    }

    private void writeTextFrame(ByteArrayOutputStream out, String id, String text) throws Exception {
        writeFrame(out, id, utf16Payload(text));
    }

    private void writeApicFrame(ByteArrayOutputStream out, byte[] image) throws Exception {
        boolean png = image.length > 4 && (image[0] & 0xff) == 0x89 && image[1] == 'P' && image[2] == 'N' && image[3] == 'G';
        String mime = png ? "image/png" : "image/jpeg";
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        b.write(0x00);
        b.write(mime.getBytes(StandardCharsets.ISO_8859_1));
        b.write(0x00);
        b.write(0x03);
        b.write(0x00);
        b.write(image);
        writeFrame(out, "APIC", b.toByteArray());
    }

    private void writeUsltFrame(ByteArrayOutputStream out, String lyric) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        b.write(0x01);
        b.write("eng".getBytes(StandardCharsets.ISO_8859_1));
        // encoding(1) + language(3) 之后是 UTF-16 内容描述符；空描述符为 2 个 0x00，随后紧接歌词文本的 BOM。
        // 之前这里多写了一个 0x00，导致 BOM 与 UTF-16LE 字节整体错位，读出的下载歌词全是乱码。
        b.write(0x00);
        b.write(0x00);
        b.write(0xFF);
        b.write(0xFE);
        b.write(lyric.getBytes(StandardCharsets.UTF_16LE));
        writeFrame(out, "USLT", b.toByteArray());
    }
}
