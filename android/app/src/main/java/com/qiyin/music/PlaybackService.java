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
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.annotation.Nullable;

import java.util.concurrent.TimeUnit;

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
    public static final String ACTION_STOP = "com.qiyin.music.action.STOP";
    public static final String ACTION_JS = "com.qiyin.music.PLAYBACK_ACTION";
    public static final String CHANNEL_ID = "qiyin_playback";
    public static final int NOTIFICATION_ID = 4201;

    private static volatile boolean playing = false;

    public static boolean isPlaying() {
        return playing;
    }

    private MediaSession mediaSession;
    private String title = "PQ音乐";
    private String artist = "";
    private String album = "";
    private String coverUrl = "";
    private String loadingCoverUrl = "";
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
        Intent intent = new Intent(ACTION_JS);
        intent.setPackage(getPackageName());
        intent.putExtra("action", action);
        if (position >= 0) intent.putExtra("position", position);
        sendBroadcast(intent);
    }

    private PendingIntent servicePendingIntent(String action, int requestCode) {
        Intent intent = new Intent(this, PlaybackService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private long currentPosition() {
        long pos = basePositionMs + (isPlaying ? Math.max(0, SystemClock.elapsedRealtime() - baseTimeMs) : 0);
        if (durationMs > 0) pos = Math.min(pos, durationMs);
        return Math.max(0, pos);
    }

    private void loadCover(final String url) {
        if (url == null || url.isEmpty()) {
            coverBitmap = null;
            coverUrl = "";
            loadingCoverUrl = "";
            return;
        }
        if (url.equals(coverUrl) && (coverBitmap != null || url.equals(loadingCoverUrl))) return;
        coverUrl = url;
        loadingCoverUrl = url;
        new Thread(() -> {
            try {
                Request req = new Request.Builder()
                        .url(url)
                        .header("User-Agent", "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36")
                        .build();
                Response res = httpClient.newCall(req).execute();
                try {
                    if (res.isSuccessful() && res.body() != null) {
                        Bitmap bmp = BitmapFactory.decodeStream(res.body().byteStream());
                        if (bmp != null) {
                            final Bitmap scaled = Bitmap.createScaledBitmap(bmp, 512, 512, true);
                            new Handler(Looper.getMainLooper()).post(() -> {
                                if (url.equals(coverUrl)) {
                                    coverBitmap = scaled;
                                    updateSession();
                                    startForeground(NOTIFICATION_ID, buildNotification());
                                }
                            });
                        }
                    }
                } finally {
                    res.close();
                }
            } catch (Exception ignored) {
            } finally {
                if (url.equals(loadingCoverUrl)) loadingCoverUrl = "";
            }
        }).start();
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
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_previous), "上一首",
                        servicePendingIntent(ACTION_PREV, 1)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, isPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play),
                        isPlaying ? "暂停" : "播放",
                        servicePendingIntent(isPlaying ? ACTION_PAUSE : ACTION_PLAY, 2)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_next), "下一首",
                        servicePendingIntent(ACTION_NEXT, 3)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, R.drawable.ic_stat_heart), isFavorite ? "取消喜欢" : "喜欢",
                        servicePendingIntent(ACTION_LIKE, 4)).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, R.drawable.ic_stat_queue), "播放队列",
                        servicePendingIntent(ACTION_QUEUE, 5)).build())
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(mediaSession.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2));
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
                .build());
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            playing = false;
            isPlaying = false;
            setSustainedPlayback(false);
            if (mediaSession != null) mediaSession.setActive(false);
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_PROGRESS.equals(action) && intent != null) {
            basePositionMs = Math.max(0, intent.getLongExtra("position", basePositionMs));
            baseTimeMs = SystemClock.elapsedRealtime();
            isPlaying = intent.getBooleanExtra("isPlaying", isPlaying);
            playing = isPlaying;
            setSustainedPlayback(isPlaying);
            updateSession();
            return START_STICKY;
        }
        if (ACTION_UPDATE.equals(action) && intent != null) {
            title = intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "PQ音乐";
            artist = intent.getStringExtra("artist") != null ? intent.getStringExtra("artist") : "";
            album = intent.getStringExtra("album") != null ? intent.getStringExtra("album") : "";
            String newCover = intent.getStringExtra("cover");
            if (newCover != null && !newCover.equals(coverUrl)) {
                loadCover(newCover);
            }
            isPlaying = intent.getBooleanExtra("isPlaying", false);
            isFavorite = intent.getBooleanExtra("isFavorite", false);
            durationMs = Math.max(0, intent.getLongExtra("duration", 0));
            basePositionMs = Math.max(0, intent.getLongExtra("position", 0));
            baseTimeMs = SystemClock.elapsedRealtime();
            playing = isPlaying;
            setSustainedPlayback(isPlaying);
        } else if (ACTION_PLAY.equals(action)) {
            isPlaying = true;
            baseTimeMs = SystemClock.elapsedRealtime();
            playing = true;
            setSustainedPlayback(true);
            updateSession();
            startForeground(NOTIFICATION_ID, buildNotification());
            sendAction("play");
            return START_STICKY;
        } else if (ACTION_PAUSE.equals(action)) {
            basePositionMs = currentPosition();
            isPlaying = false;
            playing = false;
            setSustainedPlayback(false);
            updateSession();
            startForeground(NOTIFICATION_ID, buildNotification());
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
        }
        updateSession();
        startForeground(NOTIFICATION_ID, buildNotification());
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (!isPlaying) {
            stopSelf();
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        playing = false;
        setSustainedPlayback(false);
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
