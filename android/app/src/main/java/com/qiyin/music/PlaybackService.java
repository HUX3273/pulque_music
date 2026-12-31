package com.qiyin.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.provider.Settings;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;

import androidx.annotation.Nullable;

import java.io.File;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

public class PlaybackService extends Service {
    public static final String ACTION_UPDATE = "com.qiyin.music.action.UPDATE";
    public static final String ACTION_PROGRESS = "com.qiyin.music.action.PROGRESS";
    public static final String ACTION_PLAY = "com.qiyin.music.action.PLAY";
    public static final String ACTION_PAUSE = "com.qiyin.music.action.PAUSE";
    public static final String ACTION_NEXT = "com.qiyin.music.action.NEXT";
    public static final String ACTION_PREV = "com.qiyin.music.action.PREV";
    public static final String ACTION_LIKE = "com.qiyin.music.action.LIKE";
    public static final String ACTION_QUEUE = "com.qiyin.music.action.QUEUE";
    public static final String ACTION_LYRIC = "com.qiyin.music.action.LYRIC";
    public static final String ACTION_LYRIC_LOCK = "com.qiyin.music.action.LYRIC_LOCK";
    public static final String ACTION_STOP = "com.qiyin.music.action.STOP";
    public static final String ACTION_JS = "com.qiyin.music.PLAYBACK_ACTION";
    public static final String CHANNEL_ID = "qiyin_playback";
    public static final int NOTIFICATION_ID = 4201;

    private static volatile boolean playing = false;

    public static boolean isPlaying() {
        return playing;
    }

    /**
     * 用户退出应用（返回键退出或从最近任务划掉）时立即结束播放会话：
     * 清空播放标记与待发指令、移除通知/唤醒锁并停止前台服务，避免退出后继续播到下一首。
     */
    public static void stopImmediately(Context context) {
        playing = false;
        synchronized (PENDING_ACTIONS) {
            PENDING_ACTIONS.clear();
        }
        PlaybackService svc = instance;
        if (svc != null) {
            try {
                svc.isPlaying = false;
                svc.foregroundActive = false;
                svc.focusLostTransient = false;
                svc.focusLostPermanent = false;
                svc.focusDucked = false;
                svc.abandonAudioFocus();
                svc.coverGeneration++;
                svc.coverBitmap = null;
                svc.coverUrl = "";
                svc.loadingCoverUrl = "";
                svc.failedCoverUrl = "";
                svc.setSustainedPlayback(false);
                svc.mainHandler.removeCallbacks(svc.actionRetryRunnable);
                if (svc.mediaSession != null) svc.mediaSession.setActive(false);
                svc.stopForeground(true);
            } catch (Exception ignored) {
            }
        }
        if (context != null) {
            try {
                context.stopService(new Intent(context, PlaybackService.class));
            } catch (Exception ignored) {
            }
        }
    }

    /**
     * 通知栏 / 锁屏 / 耳机按键触发的播放指令。
     * 以前只通过一次性广播发给 WebView 插件，页面在后台被冻结、插件重建或广播丢失时
     * 指令会静默消失，表现为“暂停/上一首/下一首全部失效”。现在指令进入带序号的持久队列，
     * 直接回调插件并在未收到 JS ack 前重试，插件加载/回到前台时再次 flush，JS 按 id 去重。
     */
    public interface ActionListener {
        void onPlaybackAction(String action, long position, long id);
    }

    public static final class PendingAction {
        public final long id;
        public final String action;
        public final long position;

        PendingAction(long id, String action, long position) {
            this.id = id;
            this.action = action;
            this.position = position;
        }
    }

    private static final AtomicLong ACTION_SEQ = new AtomicLong(System.currentTimeMillis());
    private static final List<PendingAction> PENDING_ACTIONS =
            Collections.synchronizedList(new ArrayList<PendingAction>());
    private static volatile ActionListener actionListener;

    public static void setActionListener(ActionListener listener) {
        actionListener = listener;
    }

    public static void clearActionListener(ActionListener listener) {
        if (actionListener == listener) actionListener = null;
    }

    public static List<PendingAction> getPendingActions() {
        synchronized (PENDING_ACTIONS) {
            return new ArrayList<PendingAction>(PENDING_ACTIONS);
        }
    }

    public static void acknowledgeAction(long id) {
        synchronized (PENDING_ACTIONS) {
            Iterator<PendingAction> it = PENDING_ACTIONS.iterator();
            while (it.hasNext()) {
                if (it.next().id == id) {
                    it.remove();
                    break;
                }
            }
        }
    }

    /** 插件加载或回到前台时调用：把尚未确认的指令立即重新投递一遍。 */
    public static void flushPendingActions() {
        ActionListener listener = actionListener;
        if (listener == null) return;
        List<PendingAction> copy = getPendingActions();
        for (PendingAction pa : copy) {
            try {
                listener.onPlaybackAction(pa.action, pa.position, pa.id);
            } catch (Exception ignored) {
            }
        }
    }

    /** 桌面歌词状态：由 JS（App.tsx 的 DesktopLyricPayload）同步，也可在原生悬浮窗/通知栏中直接修改。 */
    public static final class LyricState {
        public boolean visible = false;
        public boolean locked = false;
        public boolean playing = false;
        public boolean showTranslation = true;
        public boolean hasKaraoke = false;
        public String current = "PQ音乐 · 让每一首歌都有归处";
        public String next = "在搜索页找到喜欢的歌，点击播放";
        public String translation = "";
        public String color = "#ffffff";
        public float fontSize = 34f;
        public float opacity = 0.92f;
        public float progress = 0f;
        public int lineDurationMs = 0;
        /** 行/跳转标识：变化时（换句或用户 seek）才允许进度回退 */
        public String progressKey = "";
    }

    private static final String LYRIC_PREFS = "qiyin_desktop_lyric";
    public static final LyricState lyricState = new LyricState();
    private static boolean lyricStateLoaded = false;
    private static volatile PlaybackService instance;
    /** 应用是否处于前台：前台时桌面歌词悬浮窗必须隐藏，离开应用后才显示。 */
    private static volatile boolean appInForeground = false;
    private DesktopLyricOverlay lyricOverlay;
    private static boolean pendingLyricPermission = false;

    public static boolean isAppInForeground() {
        return appInForeground;
    }

    public static void setAppInForeground(boolean foreground) {
        if (appInForeground == foreground) return;
        appInForeground = foreground;
        PlaybackService svc = instance;
        if (svc != null) svc.onAppForegroundChanged();
    }

    private void onAppForegroundChanged() {
        if (lyricOverlay != null) {
            lyricOverlay.update(lyricState);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (lyricOverlay != null) {
            lyricOverlay.onConfigurationChanged();
        }
    }

    public static void ensureLyricStateLoaded(Context context) {
        if (lyricStateLoaded || context == null) return;
        synchronized (lyricState) {
            if (lyricStateLoaded) return;
            try {
                SharedPreferences sp = context.getApplicationContext().getSharedPreferences(LYRIC_PREFS, Context.MODE_PRIVATE);
                lyricState.visible = sp.getBoolean("visible", false);
                lyricState.locked = sp.getBoolean("locked", false);
                lyricState.showTranslation = sp.getBoolean("showTranslation", true);
                lyricState.fontSize = sp.getFloat("fontSize", 34f);
                lyricState.opacity = sp.getFloat("opacity", 0.92f);
                lyricState.color = sp.getString("color", "#ffffff");
            } catch (Exception ignored) {
            }
            lyricStateLoaded = true;
        }
    }

    public static void persistLyricState(Context context) {
        if (context == null) return;
        synchronized (lyricState) {
            try {
                SharedPreferences sp = context.getApplicationContext().getSharedPreferences(LYRIC_PREFS, Context.MODE_PRIVATE);
                sp.edit()
                        .putBoolean("visible", lyricState.visible)
                        .putBoolean("locked", lyricState.locked)
                        .putBoolean("showTranslation", lyricState.showTranslation)
                        .putFloat("fontSize", lyricState.fontSize)
                        .putFloat("opacity", lyricState.opacity)
                        .putString("color", lyricState.color)
                        .apply();
            } catch (Exception ignored) {
            }
        }
    }

    public static boolean canDrawOverlays(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT < 23) return true;
        try {
            return Settings.canDrawOverlays(context);
        } catch (Exception e) {
            return false;
        }
    }

    /** 插件更新完整歌词状态后调用；服务存活时立即反映到悬浮窗，未启动则保留至下次播放。 */
    public static void applyLyricState(Context context, boolean persist) {
        ensureLyricStateLoaded(context);
        if (persist) persistLyricState(context);
        PlaybackService svc = instance;
        if (svc != null) svc.onLyricVisualChanged();
    }

    /** 桌面歌词的开关/锁定变化后刷新 MediaSession 与通知栏按钮文案。 */
    public static void refreshLyricSystemUi(Context context) {
        PlaybackService svc = instance;
        if (svc != null) svc.onLyricStateChanged();
    }

    /** 用户在设置中授权悬浮窗权限后回到 App 时自动恢复上次的开启意图。 */
    public static void requestLyricPermissionPending(Context context) {
        pendingLyricPermission = true;
    }

    public static void onAppResumedWithOverlayPermission(Context context) {
        if (!pendingLyricPermission) return;
        if (!canDrawOverlays(context)) {
            pendingLyricPermission = false;
            return;
        }
        pendingLyricPermission = false;
        ensureLyricStateLoaded(context);
        synchronized (lyricState) {
            lyricState.visible = true;
        }
        persistLyricState(context);
        applyLyricState(context, false);
        refreshLyricSystemUi(context);
        PulqueNativePlugin.emitDesktopLyricVisible(true);
    }

    private MediaSession mediaSession;
    private boolean foregroundActive = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable actionRetryRunnable = new Runnable() {
        @Override
        public void run() {
            boolean hasPending;
            synchronized (PENDING_ACTIONS) {
                hasPending = !PENDING_ACTIONS.isEmpty();
            }
            if (!hasPending) return;
            ActionListener listener = actionListener;
            if (listener != null) {
                List<PendingAction> copy = getPendingActions();
                for (PendingAction pa : copy) {
                    try {
                        listener.onPlaybackAction(pa.action, pa.position, pa.id);
                    } catch (Exception ignored) {
                    }
                }
            }
            mainHandler.postDelayed(this, 1500);
        }
    };
    private String title = "PQ音乐";
    private String artist = "";
    private String album = "";
    private String coverUrl = "";
    private String loadingCoverUrl = "";
    private String failedCoverUrl = "";
    private int coverGeneration = 0;
    private boolean isPlaying = false;
    private boolean isFavorite = false;
    private long durationMs = 0;
    private long basePositionMs = 0;
    private long baseTimeMs = 0;
    private Bitmap coverBitmap;
    private BroadcastReceiver noisyReceiver;
    private OkHttpClient httpClient;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    // 音频焦点（被来电/导航/其他应用播放音频打断时的暂停、闪避与恢复）
    private AudioManager audioManager;
    private Object audioFocusRequest;
    private boolean hasAudioFocus = false;
    private boolean focusLostTransient = false;
    private boolean focusLostPermanent = false;
    private boolean focusDucked = false;
    private final AudioManager.OnAudioFocusChangeListener audioFocusListener = new AudioManager.OnAudioFocusChangeListener() {
        @Override
        public void onAudioFocusChange(int focusChange) {
            if (focusChange == AudioManager.AUDIOFOCUS_LOSS) {
                focusLostPermanent = true;
                focusLostTransient = false;
                focusDucked = false;
                if (isPlaying || playing || lyricState.playing) {
                    pauseForAudioFocus(false);
                } else {
                    abandonAudioFocus();
                }
            } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                focusLostTransient = true;
                focusLostPermanent = false;
                if (isPlaying || playing || lyricState.playing) {
                    pauseForAudioFocus(true);
                }
            } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                // 导航提示音等允许闪避的场景：不暂停，临时压低音量，结束后恢复原音量
                if (isPlaying && !focusDucked) {
                    focusDucked = true;
                    sendAction("audio_focus_duck");
                }
            } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
                hasAudioFocus = true;
                if (focusDucked) {
                    focusDucked = false;
                    sendAction("audio_focus_unduck");
                }
                if (focusLostTransient) {
                    focusLostTransient = false;
                    if (!focusLostPermanent) sendAction("audio_focus_gain");
                }
                focusLostPermanent = false;
            }
        }
    };

    private boolean requestAudioFocusIfNeeded() {
        if (hasAudioFocus) return true;
        if (audioManager == null) {
            audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        }
        if (audioManager == null) return true;
        try {
            int result;
            if (Build.VERSION.SDK_INT >= 26) {
                if (audioFocusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build();
                    audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                            .setAudioAttributes(attrs)
                            // 被其他应用短时占用时暂停并在结束后恢复，而不是一直压低音量听不清
                            .setWillPauseWhenDucked(true)
                            .setAcceptsDelayedFocusGain(false)
                            .setOnAudioFocusChangeListener(audioFocusListener, mainHandler)
                            .build();
                }
                result = audioManager.requestAudioFocus((AudioFocusRequest) audioFocusRequest);
            } else {
                @SuppressWarnings("deprecation")
                int legacy = audioManager.requestAudioFocus(audioFocusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
                result = legacy;
            }
            if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                hasAudioFocus = true;
                return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private void abandonAudioFocus() {
        if (audioManager != null) {
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    if (audioFocusRequest != null) {
                        audioManager.abandonAudioFocusRequest((AudioFocusRequest) audioFocusRequest);
                    }
                } else {
                    @SuppressWarnings("deprecation")
                    int ignored = audioManager.abandonAudioFocus(audioFocusListener);
                }
            } catch (Exception ignored) {
            }
        }
        hasAudioFocus = false;
        focusDucked = false;
    }

    /** 因音频焦点丢失而暂停：同步服务/通知/媒体会话状态，并把打断类型交给 JS 管理自动续播资格。 */
    private void pauseForAudioFocus(boolean transientLoss) {
        basePositionMs = currentPosition();
        baseTimeMs = SystemClock.elapsedRealtime();
        isPlaying = false;
        playing = false;
        lyricState.playing = false;
        if (transientLoss) {
            // 保存焦点请求以继续接收系统 GAIN 回调，但不再视为“当前持有焦点”：
            // 若用户在打断期间手动点播放，必须重新向系统申请，不能直接与对方应用同时出声。
            hasAudioFocus = false;
        }
        if (lyricOverlay != null) lyricOverlay.update(lyricState);
        setSustainedPlayback(false);
        if (!transientLoss) abandonAudioFocus();
        updateSession();
        try {
            startForeground(NOTIFICATION_ID, buildNotification());
            foregroundActive = true;
        } catch (Exception ignored) {
        }
        sendAction(transientLoss ? "audio_focus_loss_transient" : "audio_focus_loss");
    }

    /**
     * 锁屏/切到后台时保持 CPU 与 Wi-Fi 不休眠，避免 WebView 的 HTML5 音频被系统挂起
     * （表现为一黑屏就断、一亮屏又续播）。暂停/停止时立即释放，避免额外耗电。
     */
    private void setSustainedPlayback(boolean active) {
        try {
            if (wakeLock != null) {
                if (active) {
                    if (!wakeLock.isHeld()) wakeLock.acquire();
                } else if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
            }
        } catch (Exception ignored) {
        }
        try {
            if (wifiLock != null) {
                if (active) {
                    if (!wifiLock.isHeld()) wifiLock.acquire();
                } else if (wifiLock.isHeld()) {
                    wifiLock.release();
                }
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        try {
            audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        } catch (Exception ignored) {
            audioManager = null;
        }
        ensureLyricStateLoaded(this);
        lyricOverlay = new DesktopLyricOverlay(this, new DesktopLyricOverlay.Host() {
            @Override
            public Context hostContext() {
                return PlaybackService.this;
            }

            @Override
            public boolean hostCanDrawOverlays() {
                return canDrawOverlays(PlaybackService.this);
            }

            @Override
            public boolean hostShouldShowOverlay() {
                return !appInForeground;
            }

            @Override
            public void hostOnToggleVisible() {
                toggleDesktopLyric();
            }

            @Override
            public void hostOnToggleLocked() {
                toggleDesktopLyricLock();
            }

            @Override
            public void hostOnToggleTranslation() {
                synchronized (lyricState) {
                    lyricState.showTranslation = !lyricState.showTranslation;
                }
                persistLyricState(PlaybackService.this);
                onLyricStateChanged();
                PulqueNativePlugin.emitDesktopLyricSettings(lyricState.showTranslation, lyricState.fontSize);
            }

            @Override
            public void hostOnFontDelta(int delta) {
                synchronized (lyricState) {
                    lyricState.fontSize = Math.max(24f, Math.min(48f, lyricState.fontSize + delta));
                }
                persistLyricState(PlaybackService.this);
                onLyricStateChanged();
                PulqueNativePlugin.emitDesktopLyricSettings(lyricState.showTranslation, lyricState.fontSize);
            }

            @Override
            public void hostOnControl(String action) {
                if ("prev".equals(action)) {
                    sendAction("prev");
                } else if ("next".equals(action)) {
                    sendAction("next");
                } else if ("toggle".equals(action)) {
                    boolean nowPlaying = lyricState.playing;
                    sendAction(nowPlaying ? "pause" : "play");
                }
            }

            @Override
            public void hostOnPositionChanged(int x, int y) {
                // 位置由 Overlay 自己持久化，这里无需额外处理
            }
        });
        createChannel();
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PulqueMusic:Playback");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {
        }
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                @SuppressWarnings("deprecation")
                int mode = WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(mode, "PulqueMusic:Streaming");
                wifiLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) {
        }
        httpClient = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .build();
        mediaSession = new MediaSession(this, "PulquePlayback");
        mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        mediaSession.setSessionActivity(PendingIntent.getActivity(this, 0, open, flags));
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                sendAction("play");
            }

            @Override
            public void onPause() {
                sendAction("pause");
            }

            @Override
            public void onSkipToNext() {
                sendAction("next");
            }

            @Override
            public void onSkipToPrevious() {
                sendAction("prev");
            }

            @Override
            public void onStop() {
                sendAction("stop");
            }

            @Override
            public void onSeekTo(long pos) {
                basePositionMs = Math.max(0, pos);
                baseTimeMs = SystemClock.elapsedRealtime();
                updateSession();
                sendAction("seek", pos);
            }

            @Override
            public void onCustomAction(String action, Bundle extras) {
                if (ACTION_LYRIC.equals(action)) {
                    toggleDesktopLyric();
                } else if (ACTION_LYRIC_LOCK.equals(action)) {
                    toggleDesktopLyricLock();
                }
            }
        });
        mediaSession.setActive(true);
        noisyReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                    sendAction("pause");
                }
            }
        };
        registerReceiver(noisyReceiver, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
        onLyricStateChanged();
    }

    private boolean reconcileLyricPermission() {
        if (lyricState.visible && !canDrawOverlays(this)) {
            synchronized (lyricState) {
                lyricState.visible = false;
            }
            persistLyricState(this);
            PulqueNativePlugin.emitDesktopLyricVisible(false);
            return true;
        }
        return false;
    }

    /** 歌词文本/进度/样式的高频更新：只刷新悬浮窗，不重建通知栏与 MediaSession。 */
    private void onLyricVisualChanged() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    onLyricVisualChanged();
                }
            });
            return;
        }
        reconcileLyricPermission();
        if (lyricOverlay != null) lyricOverlay.update(lyricState);
    }

    /** 同步最新桌面歌词状态到悬浮窗 / 通知栏 / MediaSession。 */
    private void onLyricStateChanged() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    onLyricStateChanged();
                }
            });
            return;
        }
        reconcileLyricPermission();
        if (lyricOverlay != null) lyricOverlay.update(lyricState);
        if (mediaSession != null) updateSession();
        if (foregroundActive) {
            try {
                startForeground(NOTIFICATION_ID, buildNotification());
            } catch (Exception ignored) {
            }
        }
    }

    private void toggleDesktopLyric() {
        if (!lyricState.visible) {
            if (!canDrawOverlays(this)) {
                pendingLyricPermission = true;
                try {
                    Intent perm = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            android.net.Uri.parse("package:" + getPackageName()));
                    perm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(perm);
                } catch (Exception ignored) {
                }
                return;
            }
            synchronized (lyricState) {
                lyricState.visible = true;
            }
        } else {
            synchronized (lyricState) {
                lyricState.visible = false;
                lyricState.locked = false;
            }
            PulqueNativePlugin.emitDesktopLyricLocked(false);
        }
        persistLyricState(this);
        onLyricStateChanged();
        PulqueNativePlugin.emitDesktopLyricVisible(lyricState.visible);
    }

    private void toggleDesktopLyricLock() {
        synchronized (lyricState) {
            lyricState.locked = !lyricState.locked;
        }
        persistLyricState(this);
        onLyricStateChanged();
        PulqueNativePlugin.emitDesktopLyricLocked(lyricState.locked);
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "播放控制", NotificationManager.IMPORTANCE_LOW);
                channel.setDescription("PQ音乐后台播放与通知栏控制");
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void sendAction(String action) {
        sendAction(action, -1);
    }

    private void sendAction(String action, long position) {
        PendingAction pa = new PendingAction(ACTION_SEQ.incrementAndGet(), action, position);
        synchronized (PENDING_ACTIONS) {
            PENDING_ACTIONS.add(pa);
            // 防止极端情况下 JS 长时间不可用导致队列无限增长，只保留最近的指令
            while (PENDING_ACTIONS.size() > 40) PENDING_ACTIONS.remove(0);
        }
        ActionListener listener = actionListener;
        if (listener != null) {
            try {
                listener.onPlaybackAction(pa.action, pa.position, pa.id);
            } catch (Exception ignored) {
            }
        }
        // 无论是否已有监听者，都启动/保持重试：直到 JS 确认收到并处理为止
        mainHandler.removeCallbacks(actionRetryRunnable);
        mainHandler.postDelayed(actionRetryRunnable, 1500);
    }

    private PendingIntent servicePendingIntent(String action, int requestCode) {
        Intent intent = new Intent(this, PlaybackService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        // Android 8+ 后台启动普通服务会被系统拦截（通知存在但所有按键都失效）；
        // 通知按键改用 getForegroundService，服务启动后立即 startForeground。
        if (Build.VERSION.SDK_INT >= 26) {
            return PendingIntent.getForegroundService(this, requestCode, intent, flags);
        }
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private void ensureForeground() {
        if (foregroundActive) return;
        try {
            startForeground(NOTIFICATION_ID, buildNotification());
            foregroundActive = true;
        } catch (Exception ignored) {
        }
    }

    private long currentPosition() {
        long pos = basePositionMs + (isPlaying ? Math.max(0, SystemClock.elapsedRealtime() - baseTimeMs) : 0);
        if (durationMs > 0) pos = Math.min(pos, durationMs);
        return Math.max(0, pos);
    }

    /** 将任意封面裁成 512x512 方形，避免非方图被拉伸 */
    private Bitmap squareCover(Bitmap src) {
        if (src == null) return null;
        int w = src.getWidth();
        int h = src.getHeight();
        if (w <= 0 || h <= 0) return null;
        int side = Math.min(w, h);
        int left = (w - side) / 2;
        int top = (h - side) / 2;
        try {
            Bitmap out = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(out);
            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);
            canvas.drawBitmap(src, new Rect(left, top, left + side, top + side), new Rect(0, 0, 512, 512), paint);
            return out;
        } catch (Exception e) {
            return src;
        }
    }

    /**
     * 解析封面：支持 http(s)、data URL、Capacitor 本地文件/内容地址、file://、content:// 与绝对路径。
     * 必须支持本地歌曲封面，否则本地歌曲切换时会一直沿用上一首的封面。
     */
    private Bitmap decodeCover(String url) {
        try {
            if (url == null || url.isEmpty()) return null;
            if (url.startsWith("data:")) {
                int idx = url.indexOf("base64,");
                if (idx > 0) {
                    byte[] data = Base64.decode(url.substring(idx + 7), Base64.DEFAULT);
                    return squareCover(BitmapFactory.decodeByteArray(data, 0, data.length));
                }
                return null;
            }
            // Capacitor 的本地文件 URL（http://localhost/_capacitor_file_/... 或 _capacitor_content_）
            int fileMarker = url.indexOf("_capacitor_file_");
            if (fileMarker >= 0) {
                String path = url.substring(fileMarker + "_capacitor_file_".length());
                if (path.startsWith("/")) path = path.substring(1);
                int query = path.indexOf('?');
                if (query > 0) path = path.substring(0, query);
                path = Uri.decode(path);
                File file = new File(path);
                if (file.exists()) return squareCover(BitmapFactory.decodeFile(file.getAbsolutePath()));
                return null;
            }
            int contentMarker = url.indexOf("_capacitor_content_");
            if (contentMarker >= 0) {
                String raw = url.substring(contentMarker + "_capacitor_content_".length());
                if (raw.startsWith("/")) raw = raw.substring(1);
                Uri contentUri = Uri.parse(Uri.decode(raw));
                InputStream is = getContentResolver().openInputStream(contentUri);
                if (is != null) {
                    try {
                        return squareCover(BitmapFactory.decodeStream(is));
                    } finally {
                        is.close();
                    }
                }
                return null;
            }
            if (url.startsWith("http://") || url.startsWith("https://")) {
                Request.Builder builder = new Request.Builder()
                        .url(url)
                        .header("User-Agent", "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36");
                String host = Uri.parse(url).getHost();
                if (host != null) {
                    if (host.contains("126.net") || host.contains("163.com")) {
                        builder.header("Referer", "https://music.163.com/");
                    } else if (host.contains("kugou.com")) {
                        builder.header("Referer", "https://www.kugou.com/");
                    } else if (host.contains("kuwo.cn")) {
                        builder.header("Referer", "https://www.kuwo.cn/");
                    } else if (host.contains("qq.com") || host.contains("y.qq.com")) {
                        builder.header("Referer", "https://y.qq.com/");
                    }
                }
                Response res = httpClient.newCall(builder.build()).execute();
                try {
                    if (res.isSuccessful() && res.body() != null) {
                        return squareCover(BitmapFactory.decodeStream(res.body().byteStream()));
                    }
                } finally {
                    res.close();
                }
                return null;
            }
            if (url.startsWith("file://")) {
                File f = new File(Uri.parse(url).getPath());
                return f.exists() ? squareCover(BitmapFactory.decodeFile(f.getAbsolutePath())) : null;
            }
            if (url.startsWith("content://")) {
                InputStream is = getContentResolver().openInputStream(Uri.parse(url));
                if (is != null) {
                    try {
                        return squareCover(BitmapFactory.decodeStream(is));
                    } finally {
                        is.close();
                    }
                }
                return null;
            }
            if (url.startsWith("/")) {
                File f = new File(url);
                return f.exists() ? squareCover(BitmapFactory.decodeFile(f.getAbsolutePath())) : null;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private void loadCover(final String url) {
        if (url == null || url.isEmpty()) {
            coverGeneration++;
            coverBitmap = null;
            coverUrl = "";
            loadingCoverUrl = "";
            failedCoverUrl = "";
            return;
        }
        if (url.equals(coverUrl) && coverBitmap != null) {
            loadingCoverUrl = "";
            failedCoverUrl = "";
            return;
        }
        if (url.equals(failedCoverUrl)) return;
        // 换歌立即清掉上一首的封面，避免新封面下载期间通知栏/Lock screen 显示旧封面
        final int generation = ++coverGeneration;
        coverUrl = url;
        coverBitmap = null;
        failedCoverUrl = "";
        loadingCoverUrl = url;
        new Thread(() -> {
            final Bitmap scaled = decodeCover(url);
            new Handler(Looper.getMainLooper()).post(() -> {
                if (generation != coverGeneration || !url.equals(coverUrl)) return;
                loadingCoverUrl = "";
                if (scaled != null) {
                    coverBitmap = scaled;
                    failedCoverUrl = "";
                    updateSession();
                    startForeground(NOTIFICATION_ID, buildNotification());
                    foregroundActive = true;
                } else {
                    failedCoverUrl = url;
                    // 下载失败也立即刷新一次，保证不会回退显示上一首的旧图
                    updateSession();
                    startForeground(NOTIFICATION_ID, buildNotification());
                    foregroundActive = true;
                }
            });
        }).start();
    }

    private Icon lyricActionIconOn;
    private Icon lyricActionIconOff;

    /**
     * 通知栏桌面歌词入口图标：按歌词页“译”按钮的圆角方章字形风格绘制“桌”字。
     * 开启态为实心圆角方章 + 镂空“桌”，关闭态为描边方框 + “桌”字，深浅色通知栏均清晰可辨。
     */
    private Icon buildDesktopLyricActionIcon(boolean on) {
        if (on && lyricActionIconOn != null) return lyricActionIconOn;
        if (!on && lyricActionIconOff != null) return lyricActionIconOff;
        int size = 96;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        float cx = size / 2f;
        RectF rect = new RectF(7f, 7f, size - 7f, size - 7f);
        float radius = 22f;
        Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);
        Paint text = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
        text.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        text.setTextSize(60f);
        text.setTextAlign(Paint.Align.CENTER);
        Paint.FontMetrics fm = text.getFontMetrics();
        float baseline = cx - (fm.ascent + fm.descent) / 2f;
        if (on) {
            box.setStyle(Paint.Style.FILL);
            box.setColor(Color.WHITE);
            canvas.drawRoundRect(rect, radius, radius, box);
            text.setColor(Color.WHITE);
            text.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
            canvas.drawText("桌", cx, baseline, text);
            lyricActionIconOn = Icon.createWithBitmap(bmp);
            return lyricActionIconOn;
        }
        box.setStyle(Paint.Style.STROKE);
        box.setStrokeWidth(6f);
        box.setColor(Color.WHITE);
        canvas.drawRoundRect(rect, radius, radius, box);
        text.setColor(Color.WHITE);
        canvas.drawText("桌", cx, baseline, text);
        lyricActionIconOff = Icon.createWithBitmap(bmp);
        return lyricActionIconOff;
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent content = PendingIntent.getActivity(this, 0, open, flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setContentTitle(title)
                .setContentText(artist)
                .setSmallIcon(R.drawable.ic_stat_music)
                .setContentIntent(content)
                .setOngoing(isPlaying)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                // 桌面歌词开关放在动作列表首位（展开通知栏后位于左下角），图标为圆角方章“桌”字，与歌词页“译”按钮同一视觉语言
                .addAction(new Notification.Action.Builder(
                        buildDesktopLyricActionIcon(lyricState.visible),
                        lyricState.visible ? "关闭桌面歌词" : "开启桌面歌词",
                        servicePendingIntent(ACTION_LYRIC, 17)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_previous), "上一首",
                        servicePendingIntent(ACTION_PREV, 11)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, isPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play),
                        isPlaying ? "暂停" : "播放",
                        servicePendingIntent(isPlaying ? ACTION_PAUSE : ACTION_PLAY, isPlaying ? 13 : 12)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_next), "下一首",
                        servicePendingIntent(ACTION_NEXT, 14)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, R.drawable.ic_stat_heart), isFavorite ? "取消喜欢" : "喜欢",
                        servicePendingIntent(ACTION_LIKE, 15)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, R.drawable.ic_stat_queue), "播放队列",
                        servicePendingIntent(ACTION_QUEUE, 16)).build())
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(mediaSession.getSessionToken())
                        // 折叠态仍保持标准的 上一首 / 播放暂停 / 下一首 三键
                        .setShowActionsInCompactView(1, 2, 3));
        if (coverBitmap != null) {
            builder.setLargeIcon(coverBitmap);
        }
        return builder.build();
    }

    private void updateSession() {
        if (mediaSession == null) return;
        MediaMetadata.Builder mb = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, album)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        if (coverBitmap != null) {
            mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, coverBitmap);
            mb.putBitmap(MediaMetadata.METADATA_KEY_ART, coverBitmap);
        }
        mediaSession.setMetadata(mb.build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_STOP | PlaybackState.ACTION_SEEK_TO;
        mediaSession.setPlaybackState(new PlaybackState.Builder()
                .setActions(actions)
                .setState(isPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        currentPosition(), isPlaying ? 1f : 0f)
                .addCustomAction(new PlaybackState.CustomAction.Builder(
                        ACTION_LYRIC,
                        lyricState.visible ? "关闭桌面歌词" : "开启桌面歌词",
                        R.drawable.ic_stat_lyrics).build())
                .addCustomAction(new PlaybackState.CustomAction.Builder(
                        ACTION_LYRIC_LOCK,
                        lyricState.locked ? "解锁桌面歌词" : "锁定桌面歌词",
                        lyricState.locked ? R.drawable.ic_dl_lock : R.drawable.ic_dl_unlock).build())
                .build());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            // 系统异常重启服务（START_STICKY）且没有真实用户指令：不要用旧的播放状态拉起通知或播放
            playing = false;
            isPlaying = false;
            foregroundActive = false;
            setSustainedPlayback(false);
            synchronized (PENDING_ACTIONS) {
                PENDING_ACTIONS.clear();
            }
            try {
                stopForeground(true);
            } catch (Exception ignored) {
            }
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            playing = false;
            isPlaying = false;
            focusLostTransient = false;
            focusLostPermanent = false;
            focusDucked = false;
            abandonAudioFocus();
            coverGeneration++;
            coverBitmap = null;
            coverUrl = "";
            loadingCoverUrl = "";
            failedCoverUrl = "";
            setSustainedPlayback(false);
            if (mediaSession != null) mediaSession.setActive(false);
            foregroundActive = false;
            mainHandler.removeCallbacks(actionRetryRunnable);
            synchronized (PENDING_ACTIONS) {
                PENDING_ACTIONS.clear();
            }
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        // 通知按键通过 PendingIntent.getForegroundService 启动时，必须立刻 startForeground，
        // 否则系统会抛出 ForegroundServiceDidNotStartInTimeException 并丢弃后续所有控制指令。
        ensureForeground();
        if (ACTION_PROGRESS.equals(action) && intent != null) {
            basePositionMs = Math.max(0, intent.getLongExtra("position", basePositionMs));
            baseTimeMs = SystemClock.elapsedRealtime();
            isPlaying = intent.getBooleanExtra("isPlaying", isPlaying);
            playing = isPlaying;
            lyricState.playing = isPlaying;
            if (lyricOverlay != null) lyricOverlay.update(lyricState);
            setSustainedPlayback(isPlaying);
            updateSession();
            return START_STICKY;
        }
        if (ACTION_UPDATE.equals(action) && intent != null) {
            title = intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "PQ音乐";
            artist = intent.getStringExtra("artist") != null ? intent.getStringExtra("artist") : "";
            album = intent.getStringExtra("album") != null ? intent.getStringExtra("album") : "";
            String newCover = intent.getStringExtra("cover");
            if (newCover == null) newCover = "";
            boolean sameLoadedCover = newCover.equals(coverUrl) && coverBitmap != null;
            boolean sameLoadingCover = newCover.equals(loadingCoverUrl) && !loadingCoverUrl.isEmpty();
            boolean sameFailedCover = newCover.equals(failedCoverUrl) && !failedCoverUrl.isEmpty();
            if (!sameLoadedCover && !sameLoadingCover && !sameFailedCover) {
                loadCover(newCover);
            }
            boolean newPlaying = intent.getBooleanExtra("isPlaying", false);
            boolean allowPlay = true;
            if (newPlaying) {
                focusLostTransient = false;
                focusLostPermanent = false;
                focusDucked = false;
                if (!requestAudioFocusIfNeeded()) {
                    // 焦点申请被拒（如通话占用中）：保持暂停并通知 JS 停止播放
                    allowPlay = false;
                    basePositionMs = currentPosition();
                    baseTimeMs = SystemClock.elapsedRealtime();
                    lyricState.playing = false;
                    if (lyricOverlay != null) lyricOverlay.update(lyricState);
                    setSustainedPlayback(false);
                    sendAction("audio_focus_loss");
                }
            } else if (!focusLostTransient && !focusLostPermanent) {
                // 用户在应用内/通知栏主动暂停才释放焦点；因焦点打断而暂停时保留请求，等系统发回 GAIN
                abandonAudioFocus();
            }
            isPlaying = newPlaying && allowPlay;
            isFavorite = intent.getBooleanExtra("isFavorite", false);
            durationMs = Math.max(0, intent.getLongExtra("duration", 0));
            basePositionMs = Math.max(0, intent.getLongExtra("position", 0));
            baseTimeMs = SystemClock.elapsedRealtime();
            playing = isPlaying;
            lyricState.playing = isPlaying;
            if (lyricOverlay != null) lyricOverlay.update(lyricState);
            setSustainedPlayback(isPlaying);
        } else if (ACTION_PLAY.equals(action)) {
            focusLostTransient = false;
            focusLostPermanent = false;
            focusDucked = false;
            if (!requestAudioFocusIfNeeded()) {
                // 无法取得焦点时不进入播放态，避免与其他应用同时出声
                sendAction("audio_focus_loss");
                updateSession();
                startForeground(NOTIFICATION_ID, buildNotification());
                foregroundActive = true;
                return START_STICKY;
            }
            isPlaying = true;
            baseTimeMs = SystemClock.elapsedRealtime();
            playing = true;
            lyricState.playing = true;
            if (lyricOverlay != null) lyricOverlay.update(lyricState);
            setSustainedPlayback(true);
            updateSession();
            startForeground(NOTIFICATION_ID, buildNotification());
            foregroundActive = true;
            sendAction("play");
            return START_STICKY;
        } else if (ACTION_PAUSE.equals(action)) {
            basePositionMs = currentPosition();
            isPlaying = false;
            playing = false;
            lyricState.playing = false;
            focusLostTransient = false;
            focusLostPermanent = false;
            focusDucked = false;
            abandonAudioFocus();
            if (lyricOverlay != null) lyricOverlay.update(lyricState);
            setSustainedPlayback(false);
            updateSession();
            startForeground(NOTIFICATION_ID, buildNotification());
            foregroundActive = true;
            sendAction("pause");
            return START_STICKY;
        } else if (ACTION_NEXT.equals(action)) {
            sendAction("next");
            return START_STICKY;
        } else if (ACTION_PREV.equals(action)) {
            sendAction("prev");
            return START_STICKY;
        } else if (ACTION_LIKE.equals(action)) {
            sendAction("like");
            return START_STICKY;
        } else if (ACTION_QUEUE.equals(action)) {
            sendAction("queue");
            return START_STICKY;
        } else if (ACTION_LYRIC.equals(action)) {
            toggleDesktopLyric();
            return START_STICKY;
        } else if (ACTION_LYRIC_LOCK.equals(action)) {
            toggleDesktopLyricLock();
            return START_STICKY;
        }
        updateSession();
        startForeground(NOTIFICATION_ID, buildNotification());
        foregroundActive = true;
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 无论退出时是否在播放，从最近任务划掉应用都视为结束播放会话，立即收掉通知并停止服务
        stopImmediately(this);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        playing = false;
        isPlaying = false;
        foregroundActive = false;
        focusLostTransient = false;
        focusLostPermanent = false;
        focusDucked = false;
        abandonAudioFocus();
        coverGeneration++;
        coverBitmap = null;
        mainHandler.removeCallbacks(actionRetryRunnable);
        setSustainedPlayback(false);
        synchronized (PENDING_ACTIONS) {
            PENDING_ACTIONS.clear();
        }
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        if (lyricOverlay != null) {
            lyricOverlay.destroy();
            lyricOverlay = null;
        }
        if (instance == this) instance = null;
        if (noisyReceiver != null) {
            try {
                unregisterReceiver(noisyReceiver);
            } catch (Exception ignored) {
            }
        }
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
