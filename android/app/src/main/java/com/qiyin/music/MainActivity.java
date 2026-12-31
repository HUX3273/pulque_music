package com.qiyin.music;

import android.Manifest;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.animation.DecelerateInterpolator;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // 静态保存上一帧画面：即使 Activity 因配置变化重建，也能立刻盖住 WebView 恢复前的空白帧
    private static Bitmap sLastSnapshot;
    private ImageView resumeCover;
    private ImageView launchCover;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean snapshotShown = false;
    private int snapshotToken = 0;
    private int launchRevealToken = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulqueNativePlugin.class);
        super.onCreate(savedInstanceState);
        configureWebView();
        installResumeCover();
        installLaunchCover();
        if (sLastSnapshot != null && !sLastSnapshot.isRecycled()) {
            showSnapshotCover();
        }
        requestRuntimePermissions();
    }

    /**
     * 从后台返回时 WebView 的绘制表面可能被系统释放，恢复瞬间先显示一帧空白（看起来像黑屏闪一下）。
     * 保留离屏预栅格化与高渲染优先级作为第一层保障；第二层由 resumeCover 在离屏前截取真实画面、
     * 回前台时原样覆盖并等待 WebView 画出首帧后再淡出，彻底遮住空白帧。
     */
    private void configureWebView() {
        try {
            if (getBridge() == null || getBridge().getWebView() == null) return;
            WebView webView = getBridge().getWebView();
            webView.setBackgroundColor(Color.parseColor("#080b10"));
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
            WebSettings settings = webView.getSettings();
            if (settings != null) {
                if (Build.VERSION.SDK_INT >= 23) settings.setOffscreenPreRaster(true);
                settings.setLoadsImagesAutomatically(true);
            }
            if (Build.VERSION.SDK_INT >= 26) {
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        } catch (Exception ignored) {
        }
    }

    /**
     * 冷启动先由原生 launchCover 展示品牌启动图，直到 React 首屏（.mobile-shell）真正挂载后再淡出。
     * WebView 首次初始化与 JS 解析在低端机/模拟器上耗时较长，避免 Activity 首帧到 React 首帧之间出现空白黑屏。
     */
    private void installLaunchCover() {
        try {
            ViewGroup content = findViewById(android.R.id.content);
            if (content == null || launchCover != null) return;
            launchCover = new ImageView(this);
            launchCover.setScaleType(ImageView.ScaleType.FIT_CENTER);
            launchCover.setBackgroundColor(Color.parseColor("#080b10"));
            launchCover.setImageResource(R.drawable.splash);
            launchCover.setClickable(false);
            launchCover.setFocusable(false);
            launchCover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            lp.gravity = Gravity.CENTER;
            content.addView(launchCover, lp);
            launchCover.setElevation(10001f);
            launchCover.bringToFront();
            startLaunchRevealWatcher();
        } catch (Exception ignored) {
        }
    }

    private void startLaunchRevealWatcher() {
        final int token = ++launchRevealToken;
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) {
            mainHandler.postDelayed(() -> {
                if (token == launchRevealToken) fadeOutLaunchCover();
            }, 900);
            return;
        }
        final long deadline = SystemClock.uptimeMillis() + 12000;
        final Runnable[] holder = new Runnable[1];
        holder[0] = () -> {
            if (token != launchRevealToken || launchCover == null) return;
            try {
                webView.evaluateJavascript(
                        "(function(){try{return document.querySelector('.mobile-shell')?1:0}catch(e){return 0}})()",
                        value -> {
                            if (token != launchRevealToken) return;
                            if (value != null && value.contains("1")) {
                                revealLaunchCoverOnNextDraw(webView, token);
                            } else if (SystemClock.uptimeMillis() < deadline) {
                                mainHandler.postDelayed(holder[0], 80);
                            } else {
                                fadeOutLaunchCover();
                            }
                        });
            } catch (Exception e) {
                if (SystemClock.uptimeMillis() < deadline) mainHandler.postDelayed(holder[0], 160);
                else fadeOutLaunchCover();
            }
        };
        mainHandler.postDelayed(holder[0], 60);
    }

    /**
     * JS rAF 只代表渲染线程提交，低端机上 WebView 真正合成上屏可能还要数秒。
     * 因此再等待原生 WebView 的一次真实 onDraw，并停留一小段时间让首帧完成合成后再淡出，避免露出空白底。
     */
    private void revealLaunchCoverOnNextDraw(WebView webView, int token) {
        try {
            final ViewTreeObserver vto = webView.getViewTreeObserver();
            final ViewTreeObserver.OnDrawListener[] holder = new ViewTreeObserver.OnDrawListener[1];
            holder[0] = () -> {
                try {
                    if (vto.isAlive()) vto.removeOnDrawListener(holder[0]);
                    else if (webView.getViewTreeObserver().isAlive()) {
                        webView.getViewTreeObserver().removeOnDrawListener(holder[0]);
                    }
                } catch (Exception ignored) {
                }
                mainHandler.postDelayed(() -> {
                    if (token == launchRevealToken) fadeOutLaunchCover();
                }, 200);
            };
            vto.addOnDrawListener(holder[0]);
            mainHandler.postDelayed(() -> {
                if (token != launchRevealToken) return;
                try {
                    if (vto.isAlive()) vto.removeOnDrawListener(holder[0]);
                } catch (Exception ignored) {
                }
                fadeOutLaunchCover();
            }, 6000);
        } catch (Exception e) {
            mainHandler.postDelayed(() -> {
                if (token == launchRevealToken) fadeOutLaunchCover();
            }, 600);
        }
    }

    private void fadeOutLaunchCover() {
        try {
            if (launchCover == null || launchCover.getVisibility() != View.VISIBLE) return;
            launchRevealToken++;
            launchCover.animate()
                    .alpha(0f)
                    .setDuration(180)
                    .setInterpolator(new DecelerateInterpolator())
                    .withEndAction(() -> {
                        if (launchCover != null) {
                            launchCover.setVisibility(View.GONE);
                            launchCover.setAlpha(1f);
                        }
                    })
                    .start();
        } catch (Exception ignored) {
        }
    }

    private void installResumeCover() {
        try {
            ViewGroup content = findViewById(android.R.id.content);
            if (content == null || resumeCover != null) return;
            resumeCover = new ImageView(this);
            resumeCover.setScaleType(ImageView.ScaleType.FIT_XY);
            resumeCover.setBackgroundColor(Color.parseColor("#080b10"));
            resumeCover.setClickable(false);
            resumeCover.setFocusable(false);
            resumeCover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            lp.gravity = Gravity.CENTER;
            content.addView(resumeCover, lp);
            resumeCover.setVisibility(View.GONE);
            resumeCover.setElevation(10000f);
        } catch (Exception ignored) {
        }
    }

    private void showSnapshotCover() {
        try {
            if (resumeCover == null) installResumeCover();
            if (resumeCover == null || sLastSnapshot == null || sLastSnapshot.isRecycled()) return;
            resumeCover.animate().cancel();
            resumeCover.setImageBitmap(sLastSnapshot);
            resumeCover.setAlpha(1f);
            resumeCover.setVisibility(View.VISIBLE);
            resumeCover.bringToFront();
            snapshotShown = true;
        } catch (Exception ignored) {
        }
    }

    private void captureSnapshot() {
        try {
            View decor = getWindow().getDecorView();
            int w = decor.getWidth();
            int h = decor.getHeight();
            if (w <= 0 || h <= 0) return;
            if (Build.VERSION.SDK_INT >= 26) {
                final Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                PixelCopy.request(getWindow(), bitmap, result -> {
                    if (result == PixelCopy.SUCCESS && !isFinishing() && !isDestroyed() && hasVisibleContent(bitmap)) {
                        replaceLastSnapshot(bitmap);
                    } else {
                        bitmap.recycle();
                    }
                }, mainHandler);
            } else {
                Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                decor.draw(canvas);
                if (hasVisibleContent(bitmap)) replaceLastSnapshot(bitmap);
                else bitmap.recycle();
            }
        } catch (Exception ignored) {
        }
    }

    private void replaceLastSnapshot(Bitmap next) {
        Bitmap old = sLastSnapshot;
        sLastSnapshot = next;
        if (old != null && old != next && !old.isRecycled()) {
            old.recycle();
        }
    }

    /** 纯色/透明画面不作为遮罩，避免把一张黑图盖在新内容上。 */
    private boolean hasVisibleContent(Bitmap bitmap) {
        try {
            int w = bitmap.getWidth();
            int h = bitmap.getHeight();
            if (w < 8 || h < 8) return false;
            int first = bitmap.getPixel(w / 2, h / 2);
            for (int gy = 1; gy <= 5; gy++) {
                for (int gx = 1; gx <= 4; gx++) {
                    int px = bitmap.getPixel(w * gx / 5, h * gy / 6);
                    if (px != first) return true;
                }
            }
            return false;
        } catch (Exception ignored) {
            return true;
        }
    }

    /**
     * 快照盖住画面后，监听 WebView 恢复后的第一帧绘制；首帧画出后再停留 90ms 淡出，
     * 若设备较慢迟迟没有绘制回调，则 420ms 后兜底淡出，避免遮罩滞留。
     */
    private void revealAfterFirstDraw() {
        if (!snapshotShown || resumeCover == null) return;
        final int token = ++snapshotToken;
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        final Runnable reveal = () -> {
            if (token != snapshotToken) return;
            fadeOutCover();
        };
        if (webView == null) {
            mainHandler.postDelayed(reveal, 240);
            return;
        }
        try {
            final ViewTreeObserver vto = webView.getViewTreeObserver();
            final ViewTreeObserver.OnDrawListener[] holder = new ViewTreeObserver.OnDrawListener[1];
            holder[0] = () -> {
                try {
                    if (vto.isAlive()) vto.removeOnDrawListener(holder[0]);
                    else if (webView.getViewTreeObserver().isAlive()) {
                        webView.getViewTreeObserver().removeOnDrawListener(holder[0]);
                    }
                } catch (Exception ignored) {
                }
                webView.post(() -> mainHandler.postDelayed(reveal, 90));
            };
            vto.addOnDrawListener(holder[0]);
            mainHandler.postDelayed(() -> {
                if (token != snapshotToken) return;
                try {
                    if (webView.getViewTreeObserver().isAlive()) {
                        webView.getViewTreeObserver().removeOnDrawListener(holder[0]);
                    }
                } catch (Exception ignored) {
                }
                reveal.run();
            }, 420);
        } catch (Exception ignored) {
            mainHandler.postDelayed(reveal, 240);
        }
        try {
            webView.postInvalidateOnAnimation();
        } catch (Exception ignored) {
        }
    }

    private void fadeOutCover() {
        try {
            if (resumeCover == null || resumeCover.getVisibility() != View.VISIBLE) {
                snapshotShown = false;
                return;
            }
            snapshotShown = false;
            resumeCover.animate()
                    .alpha(0f)
                    .setDuration(220)
                    .setInterpolator(new DecelerateInterpolator())
                    .withEndAction(() -> {
                        if (resumeCover != null) {
                            resumeCover.setVisibility(View.GONE);
                            resumeCover.setAlpha(1f);
                        }
                    })
                    .start();
        } catch (Exception ignored) {
        }
    }

    /**
     * 锁屏或切后台时 Chromium WebView 默认会降低页面优先级、暂停定时器甚至挂起 HTML5 音频，
     * 导致“黑屏就断、亮屏续播”。这里保持 WebView 的页面时钟运行，真正阻止 CPU 休眠由
     * PlaybackService 的 PARTIAL_WAKE_LOCK + WifiLock 负责。
     */
    private void keepWebViewAlive() {
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().onResume();
                getBridge().getWebView().resumeTimers();
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onPause() {
        try {
            if (!isFinishing() && !isChangingConfigurations()) {
                captureSnapshot();
            }
        } catch (Exception ignored) {
        }
        super.onPause();
        keepWebViewAlive();
    }

    @Override
    public void onResume() {
        super.onResume();
        keepWebViewAlive();
        if (sLastSnapshot != null && !isFinishing()) {
            if (resumeCover == null || resumeCover.getVisibility() != View.VISIBLE) {
                showSnapshotCover();
            }
            revealAfterFirstDraw();
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        PlaybackService.setAppInForeground(true);
        keepWebViewAlive();
    }

    @Override
    public void onStop() {
        PlaybackService.setAppInForeground(false);
        super.onStop();
        // Capacitor 的 super.onStop() 会暂停 WebView 渲染/计时器，这里在之后重新保活，配合快照遮罩消除回前台空白
        keepWebViewAlive();
    }

    @Override
    public void onDestroy() {
        if (launchCover != null) {
            launchCover.animate().cancel();
            launchCover.setImageDrawable(null);
        }
        if (resumeCover != null) {
            resumeCover.animate().cancel();
            resumeCover.setImageDrawable(null);
        }
        super.onDestroy();
    }

    private boolean granted(String permission) {
        try {
            return androidx.core.content.ContextCompat.checkSelfPermission(this, permission)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED;
        } catch (Exception ignored) {
            return true;
        }
    }

    private void requestRuntimePermissions() {
        try {
            String[] wanted;
            if (Build.VERSION.SDK_INT >= 33) {
                wanted = new String[]{
                        Manifest.permission.READ_MEDIA_AUDIO,
                        Manifest.permission.POST_NOTIFICATIONS
                };
            } else if (Build.VERSION.SDK_INT >= 29) {
                wanted = new String[]{Manifest.permission.READ_EXTERNAL_STORAGE};
            } else {
                wanted = new String[]{
                        Manifest.permission.READ_EXTERNAL_STORAGE,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE
                };
            }
            java.util.ArrayList<String> missing = new java.util.ArrayList<>();
            for (String permission : wanted) {
                if (!granted(permission)) missing.add(permission);
            }
            // 已经授权时不再走系统权限 IPC，减少冷启动开销
            if (missing.isEmpty()) return;
            ActivityCompat.requestPermissions(
                    this,
                    missing.toArray(new String[0]),
                    1001
            );
        } catch (Exception ignored) {
        }
    }
}
