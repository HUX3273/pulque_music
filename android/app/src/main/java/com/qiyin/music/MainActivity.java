package com.qiyin.music;

import android.Manifest;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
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
    private boolean appWentBackground = false;
    private int snapshotToken = 0;
    private int launchRevealToken = 0;
    // 每次发起/取消截图请求都递增；迟到的 PixelCopy 回调必须丢弃，避免回前台后还替换/回收正在展示的快照
    private int snapshotRequestToken = 0;
    private boolean captureInFlight = false;
    // 只有成功截到“本轮切后台那一刻”的新快照才允许回前台展示，避免快速切换时误把上一页旧快照盖在当前页上
    private int freshSnapshotToken = -1;
    // 回前台时等 JS 明确报告“页面已完成首帧提交”后再揭开快照，并在其后的首帧 onDraw 后淡出
    private boolean awaitingForegroundReady = false;
    private int foregroundReadyToken = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulqueNativePlugin.class);
        super.onCreate(savedInstanceState);
        configureWebView();
        installResumeCover();
        installLaunchCover();
        // 仅 Activity 重建（如配置变化）时才用上一帧快照遮挡；
        // 用户主动退出后重新启动属于全新会话，必须直接展示首页/启动图，绝不能先闪出上次退出前的页面截图。
        if (savedInstanceState != null && sLastSnapshot != null && !sLastSnapshot.isRecycled()) {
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
                // 页面运行在 https://localhost，而部分音源（如酷我 MusicFree）返回 http 直链。
                // 默认 MIXED_CONTENT_NEVER_ALLOW 会把音频请求直接拦截，表现为
                // “当前音频格式或地址不受支持”（MEDIA_ELEMENT_ERROR: Format error）；
                // 应用本身已声明 usesCleartextTraffic，这里放行本地可信页面加载 http 音频资源。
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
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
            // 快照与当前画面保持等比：后续按宽高比在 CENTER_CROP / FIT_CENTER 间选择，禁止 FIT_XY 拉伸变形
            resumeCover.setScaleType(ImageView.ScaleType.CENTER_CROP);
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

    /** 显示后台前的画面快照；返回是否成功盖住（尺寸差异过大/无可用快照时返回 false，直接等 WebView 自己恢复）。 */
    private boolean showSnapshotCover() {
        try {
            if (resumeCover == null) installResumeCover();
            if (resumeCover == null || sLastSnapshot == null || sLastSnapshot.isRecycled()) return false;
            // 快照与内容区尺寸/宽高比差异过大时不要硬拉伸或裁切，避免“形变/错位”的观感
            View content = findViewById(android.R.id.content);
            int dw = content != null ? content.getWidth() : 0;
            int dh = content != null ? content.getHeight() : 0;
            if ((dw <= 0 || dh <= 0) && getWindow() != null && getWindow().getDecorView() != null) {
                dw = getWindow().getDecorView().getWidth();
                dh = getWindow().getDecorView().getHeight();
            }
            int sw = sLastSnapshot.getWidth();
            int sh = sLastSnapshot.getHeight();
            if (dw > 0 && dh > 0 && sw > 0 && sh > 0) {
                double snapRatio = (double) sw / (double) sh;
                double viewRatio = (double) dw / (double) dh;
                if (Math.abs(snapRatio - viewRatio) / viewRatio > 0.04) {
                    return false;
                }
                resumeCover.setScaleType(ImageView.ScaleType.CENTER_CROP);
            } else {
                resumeCover.setScaleType(ImageView.ScaleType.FIT_CENTER);
            }
            resumeCover.animate().cancel();
            // setImageBitmap 会先摘掉旧 drawable，再挂上新快照，避免旧动画/延迟绘制引用被回收的位图
            resumeCover.setImageBitmap(sLastSnapshot);
            resumeCover.setAlpha(1f);
            resumeCover.setVisibility(View.VISIBLE);
            resumeCover.bringToFront();
            snapshotShown = true;
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    /** 回前台但本轮截图尚未完成/不可用时，用不透明纯深色遮罩占位；新快照到达后会立即替换，绝不露出 WebView 空白帧。 */
    private boolean showNeutralCover() {
        try {
            if (resumeCover == null) installResumeCover();
            if (resumeCover == null) return false;
            resumeCover.animate().cancel();
            resumeCover.setImageDrawable(null);
            resumeCover.setAlpha(1f);
            resumeCover.setVisibility(View.VISIBLE);
            resumeCover.bringToFront();
            snapshotShown = true;
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    /** 取消尚未完成的快照请求：回调迟到时不得替换或回收正在显示的快照。 */
    private void cancelPendingCapture() {
        snapshotRequestToken++;
        captureInFlight = false;
    }

    private void captureSnapshot() {
        try {
            if (captureInFlight) return;
            // 只截内容区（不含系统状态栏/导航栏），保证与 resumeCover 的位置、尺寸、宽高比完全一致，
            // 回前台揭开遮罩时不会因为状态栏高度/裁切比例产生一帧位移感。
            View content = findViewById(android.R.id.content);
            if (content == null) return;
            final int w = content.getWidth();
            final int h = content.getHeight();
            if (w <= 0 || h <= 0) return;
            final int[] loc = new int[2];
            content.getLocationInWindow(loc);
            final int requestToken = ++snapshotRequestToken;
            captureInFlight = true;
            if (Build.VERSION.SDK_INT >= 26 && getWindow() != null && getWindow().getDecorView() != null) {
                // PixelCopy.request(View, ...) 仅 API 34+ 可用：这里对 Window 取全窗口帧，再按内容区在窗口中的
                // 实际位置裁剪，既兼容旧系统，又保证快照与铺满内容区的 resumeCover 严丝合缝。
                final View decor = getWindow().getDecorView();
                final int fullW = Math.max(1, decor.getWidth());
                final int fullH = Math.max(1, decor.getHeight());
                final Bitmap full = Bitmap.createBitmap(fullW, fullH, Bitmap.Config.ARGB_8888);
                PixelCopy.request(getWindow(), full, result -> {
                    captureInFlight = false;
                    if (requestToken != snapshotRequestToken || isFinishing() || isDestroyed()) {
                        full.recycle();
                        return;
                    }
                    if (result == PixelCopy.SUCCESS) {
                        Bitmap bitmap = cropContentFromWindow(full, loc[0], loc[1], w, h);
                        if (full != bitmap && !full.isRecycled()) full.recycle();
                        if (hasVisibleContent(bitmap)) {
                            Log.i("PqSnap", "pixelcopy ok token=" + requestToken + " size=" + bitmap.getWidth() + "x" + bitmap.getHeight() + " t=" + SystemClock.uptimeMillis());
                            freshSnapshotToken = requestToken;
                            replaceLastSnapshot(bitmap, true);
                        } else {
                            Log.i("PqSnap", "pixelcopy blank token=" + requestToken + " t=" + SystemClock.uptimeMillis());
                            bitmap.recycle();
                        }
                    } else {
                        Log.i("PqSnap", "pixelcopy fail result=" + result + " token=" + requestToken + " t=" + SystemClock.uptimeMillis());
                        full.recycle();
                    }
                }, mainHandler);
            } else {
                Bitmap bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                canvas.translate(-loc[0], -loc[1]);
                content.draw(canvas);
                captureInFlight = false;
                if (requestToken == snapshotRequestToken && hasVisibleContent(bitmap)) {
                    freshSnapshotToken = requestToken;
                    replaceLastSnapshot(bitmap, true);
                } else {
                    bitmap.recycle();
                }
            }
        } catch (Exception ignored) {
            captureInFlight = false;
        }
    }

    /** 从全窗口截图里裁出内容区（去掉状态栏/导航栏与窗口偏移），边界自动夹取；失败时原样返回。 */
    private Bitmap cropContentFromWindow(Bitmap full, int left, int top, int width, int height) {
        try {
            int x = Math.max(0, Math.min(left, full.getWidth() - 1));
            int y = Math.max(0, Math.min(top, full.getHeight() - 1));
            int w = Math.min(width, full.getWidth() - x);
            int h = Math.min(height, full.getHeight() - y);
            if (w <= 0 || h <= 0) return full;
            if (x == 0 && y == 0 && w == full.getWidth() && h == full.getHeight()) return full;
            return Bitmap.createBitmap(full, x, y, w, h);
        } catch (Exception ignored) {
            return full;
        }
    }

    /**
     * 替换后台快照。若新截图回得较晚而回前台遮罩还在等待揭开，直接刷新遮罩上的图片，
     * 避免上一轮留下的旧页面快照（例如封面页）盖在当前页面（例如歌词页）上。
     */
    private void replaceLastSnapshot(Bitmap next, boolean refreshVisibleCover) {
        Bitmap old = sLastSnapshot;
        sLastSnapshot = next;
        boolean refreshed = false;
        if (refreshVisibleCover && snapshotShown && resumeCover != null
                && resumeCover.getVisibility() == View.VISIBLE) {
            try {
                resumeCover.animate().cancel();
                resumeCover.setImageBitmap(next);
                resumeCover.setAlpha(1f);
                resumeCover.bringToFront();
                refreshed = true;
            } catch (Exception ignored) {
            }
        }
        if (old == null || old == next || old.isRecycled()) return;
        Drawable showing = resumeCover != null ? resumeCover.getDrawable() : null;
        boolean heldByCover = showing instanceof BitmapDrawable && ((BitmapDrawable) showing).getBitmap() == old;
        if (!heldByCover) {
            old.recycle();
            return;
        }
        // 旧快照仍挂在 resumeCover 上时绝不能直接 recycle，否则下一帧绘制会抛
        // “Canvas: trying to use a recycled bitmap”直接崩溃；隐藏状态下先摘掉引用再回收。
        if (resumeCover.getVisibility() != View.VISIBLE) {
            resumeCover.setImageDrawable(null);
            old.recycle();
        }
        // 可见且未刷新时保持原状，由后续 showSnapshotCover 替换 drawable 后再交给 GC/淡出结束回收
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
     * 快照盖住画面后，监听 WebView 恢复后的第一帧绘制；首帧画出并停稳 130ms 后再淡出，
     * 若设备较慢迟迟没有绘制回调，则 760ms 后兜底淡出，避免 WebView 首帧未出就提前露出黑屏。
     */
    private void revealAfterFirstDraw() {
        if (!snapshotShown || resumeCover == null) return;
        final int token = ++snapshotToken;
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        final boolean[] fired = new boolean[]{false};
        final Runnable reveal = () -> {
            if (token != snapshotToken || fired[0]) return;
            fired[0] = true;
            fadeOutCover();
        };
        if (webView == null) {
            mainHandler.postDelayed(reveal, 200);
            return;
        }
        try {
            final ViewTreeObserver vto = webView.getViewTreeObserver();
            final ViewTreeObserver.OnDrawListener[] holder = new ViewTreeObserver.OnDrawListener[1];
            holder[0] = () -> {
                if (fired[0] || token != snapshotToken) return;
                fired[0] = true;
                // 不能在 onDraw 分发过程中同步 removeOnDrawListener（可能抛 IllegalStateException），
                // 移到 WebView.post 里移除，并保证整轮只触发一次淡出。
                webView.post(() -> {
                    if (token != snapshotToken) return;
                    try {
                        if (webView.getViewTreeObserver().isAlive()) {
                            webView.getViewTreeObserver().removeOnDrawListener(holder[0]);
                        }
                    } catch (Exception ignored) {
                    }
                    mainHandler.postDelayed(() -> {
                        if (token == snapshotToken) fadeOutCover();
                    }, 28);
                });
            };
            vto.addOnDrawListener(holder[0]);
            // 兜底：若设备较慢迟迟没有 onDraw 回调，最多 420ms 后也淡出，避免遮罩长时间停留
            mainHandler.postDelayed(() -> {
                if (token != snapshotToken || fired[0]) return;
                fired[0] = true;
                try {
                    if (vto.isAlive()) vto.removeOnDrawListener(holder[0]);
                } catch (Exception ignored) {
                }
                fadeOutCover();
            }, 420);
        } catch (Exception ignored) {
            mainHandler.postDelayed(reveal, 200);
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
            Log.i("PqSnap", "fadeOutCover t=" + SystemClock.uptimeMillis());
            final Drawable fadingDrawable = resumeCover.getDrawable();
            resumeCover.animate().cancel();
            resumeCover.animate()
                    .alpha(0f)
                    .setDuration(110)
                    .setInterpolator(new DecelerateInterpolator())
                    .withEndAction(() -> {
                        if (resumeCover != null) {
                            resumeCover.setVisibility(View.GONE);
                            resumeCover.setAlpha(1f);
                            // 淡出后立即解除 drawable 对快照位图的引用，后续替换/回收 sLastSnapshot 才安全
                            if (resumeCover.getDrawable() == fadingDrawable) {
                                resumeCover.setImageDrawable(null);
                            }
                        }
                    })
                    .start();
        } catch (Exception ignored) {
        }
    }

    /**
     * JS 在回前台并完成双 rAF 首帧提交后调用（见 App.tsx DesktopLyricRuntime）。
     * 此时快照继续保持完全不透明，等到 WebView 真正 onDraw 出这一帧后再淡出，
     * 避免 WebView 恢复期间把未绘制完的半透明/旧图层露出来形成闪屏。
     */
    public void onForegroundContentReady() {
        Log.i("PqSnap", "contentReady awaiting=" + awaitingForegroundReady + " shown=" + snapshotShown + " t=" + SystemClock.uptimeMillis());
        if (!awaitingForegroundReady) return;
        awaitingForegroundReady = false;
        foregroundReadyToken++;
        if (snapshotShown) revealAfterFirstDraw();
    }

    @Override
    protected void onUserLeaveHint() {
        try {
            if (!isFinishing() && !isChangingConfigurations()) captureSnapshot();
        } catch (Exception ignored) {
        }
        super.onUserLeaveHint();
    }

    /**
     * 后台保活只恢复 WebView 计时器；绝不再额外调用 webView.onResume()。
     * Capacitor 每次回前台已经调用过 onResume，重复调用会造成 Chromium WebView 生命周期状态不平衡，
     * 长时间运行后可能在 libwebviewchromium 内触发 native 空指针崩溃。
     */
    private void keepWebViewAlive() {
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().resumeTimers();
            }
        } catch (Exception ignored) {
        }
    }

    /** 向页面派发原生前后台事件：WebView 保活会让 document.visibilityState 失真，页面以该事件为准。 */
    private void dispatchLifecycleToJs(String eventName) {
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('" + eventName + "'));", null);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onPause() {
        Log.i("PqSnap", "onPause inFlight=" + captureInFlight + " token=" + snapshotRequestToken + " t=" + SystemClock.uptimeMillis());
        try {
            if (!isFinishing() && !isChangingConfigurations()) {
                captureSnapshot();
            }
        } catch (Exception ignored) {
        }
        super.onPause();
        // 正在退出应用时不要再把 WebView 拉回运行态，否则 HTML5 音频会在后台继续播放并自动切到下一首
        if (!isFinishing() && !isChangingConfigurations()) {
            keepWebViewAlive();
            dispatchLifecycleToJs("pulque:native-background");
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        keepWebViewAlive();
        // 注意：不要在这里取消 onPause 发起的 PixelCopy。若截图稍晚才返回，replaceLastSnapshot
        // 会用它刷新正在等待揭开的遮罩，反而能纠正旧页面快照；只有再次发起新截图时旧请求才作废。
        // 只有真正切到后台再回来（经过 onStop）才用快照盖住；下拉通知栏/系统弹窗导致的 onPause 不显示快照，避免无谓遮挡
        boolean fromBackground = appWentBackground;
        appWentBackground = false;
        boolean coverVisible = resumeCover != null && resumeCover.getVisibility() == View.VISIBLE;
        boolean haveFreshSnapshot = freshSnapshotToken == snapshotRequestToken && !captureInFlight;
        Log.i("PqSnap", "onResume fromBg=" + fromBackground + " cover=" + coverVisible + " fresh=" + haveFreshSnapshot + " inFlight=" + captureInFlight + " t=" + SystemClock.uptimeMillis());
        if ((coverVisible || fromBackground) && !isFinishing()) {
            boolean shown = coverVisible;
            if (!shown) {
                if (haveFreshSnapshot && sLastSnapshot != null && !sLastSnapshot.isRecycled()) {
                    shown = showSnapshotCover();
                }
                if (!shown) shown = showNeutralCover();
            }
            if (shown) {
                awaitingForegroundReady = true;
                final int waitToken = ++foregroundReadyToken;
                // 正常由 JS 首帧提交后调用 onForegroundContentReady() 立即揭开；
                // 兜底 900ms 后才按首个 onDraw 淡出，避免 JS 异常时遮罩长时间遮住画面。
                mainHandler.postDelayed(() -> {
                    if (waitToken == foregroundReadyToken && awaitingForegroundReady) {
                        awaitingForegroundReady = false;
                        revealAfterFirstDraw();
                    }
                }, 900);
            }
        }
        dispatchLifecycleToJs("pulque:native-foreground");
    }

    @Override
    public void onStart() {
        super.onStart();
        PlaybackService.setAppInForeground(true);
        keepWebViewAlive();
    }

    @Override
    public void onStop() {
        Log.i("PqSnap", "onStop t=" + SystemClock.uptimeMillis());
        appWentBackground = true;
        foregroundReadyToken++;
        awaitingForegroundReady = false;
        PlaybackService.setAppInForeground(false);
        super.onStop();
        // Capacitor 的 super.onStop() 会暂停 WebView 渲染/计时器，这里在之后重新保活，配合快照遮罩消除回前台空白；
        // 退出应用（isFinishing）时绝不能重新保活，否则退出后音乐仍会继续播并跳到下一首
        if (!isFinishing() && !isDestroyed()) keepWebViewAlive();
    }

    @Override
    public void onDestroy() {
        if (isFinishing()) {
            // 不再手动调用 webView.onPause()/pauseTimers()：Capacitor 的 bridge.onDestroy 会统一销毁 WebView，
            // 退出阶段重复触发 Chromium 生命周期是 libwebviewchromium native 崩溃的高风险来源。
            PlaybackService.stopImmediately(this);
        }
        if (launchCover != null) {
            launchCover.animate().cancel();
            launchCover.setImageDrawable(null);
        }
        if (resumeCover != null) {
            resumeCover.animate().cancel();
            resumeCover.setImageDrawable(null);
        }
        cancelPendingCapture();
        if (isFinishing()) {
            // 退出应用即丢弃上一会话的静态快照，避免同一进程再次冷启动时闪回旧页面
            foregroundReadyToken++;
            awaitingForegroundReady = false;
            snapshotShown = false;
            Bitmap old = sLastSnapshot;
            sLastSnapshot = null;
            if (old != null && !old.isRecycled()) {
                try {
                    old.recycle();
                } catch (Exception ignored) {
                }
            }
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
