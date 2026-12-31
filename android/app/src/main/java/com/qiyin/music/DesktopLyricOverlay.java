package com.qiyin.music;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.PowerManager;
import android.os.Looper;
import android.os.SystemClock;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Android 悬浮桌面歌词窗口：
 * - 无底色、无边框的纯文字悬浮：逐字卡拉 OK 高亮 + 翻译 + 下一句（文字自带柔和阴影）
 * - 水平方向始终强制居中，不允许左右拖动；仅支持上下拖动
 * - 在 PQ 音乐应用处于前台时自动隐藏，离开应用/回到桌面后才显示
 * - 点击展开/自动收起工具栏（上一首/播放暂停/下一首/翻译/字号/锁定/关闭）
 * - 竖屏与横屏分别记忆垂直位置，旋转后自动恢复对应方向的记忆位置
 * - 弹簧入场/退场、锁定时点击穿透
 */
public class DesktopLyricOverlay {
    public interface Host {
        Context hostContext();
        boolean hostCanDrawOverlays();
        /** 应用不在前台时才允许显示悬浮歌词。 */
        boolean hostShouldShowOverlay();
        void hostOnToggleVisible();
        void hostOnToggleLocked();
        void hostOnToggleTranslation();
        void hostOnFontDelta(int delta);
        void hostOnControl(String action);
        void hostOnPositionChanged(int x, int y);
    }

    private static final String PREFS = "qiyin_desktop_lyric_pos";
    private static final String PREF_Y_PORTRAIT = "y_portrait";
    private static final String PREF_Y_LANDSCAPE = "y_landscape";
    private final Context context;
    private final Host host;
    private final SharedPreferences prefs;
    private final WindowManager windowManager;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final float density;

    private FrameLayout root;
    private LinearLayout toolbar;
    private ImageView lockBtn;
    private ImageView playBtn;
    private TextView transBtn;
    private KaraokeTextView currentView;
    private FrameLayout lineStage;
    private TextView translationView;
    private KaraokeTextView swapView;
    private WindowManager.LayoutParams windowParams;
    private boolean attached = false;
    private boolean hiding = false;
    private boolean toolbarShown = false;
    private boolean locked = false;
    private boolean playing = false;
    private boolean showTranslation = true;
    private boolean karaoke = false;
    private Boolean lastPlayingIcon;
    private Boolean lastLockIcon;
    private Integer lastTranslateButtonState;

    private String currentText = "";
    private String translationText = "";
    private int highlightColor = Color.WHITE;
    private float fontSizeSp = 26f;
    private float opacity = 0.92f;
    private float baseProgress = 0f;
    private long progressStampMs = 0L;
    private int lineDurationMs = 0;
    private float renderedProgress = -1f;
    private String progressKey = "";
    private boolean frameLoopActive = false;

    /** 当前方向下记住的垂直位置（-1 表示使用默认位置）。 */
    private int savedY = -1;
    private int screenWidth;
    private int screenHeight;

    private boolean isScreenInteractive() {
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isInteractive();
        } catch (Exception ignored) {
            return true;
        }
    }

    private final Runnable frameRunnable = new Runnable() {
        @Override
        public void run() {
            if (!attached) {
                frameLoopActive = false;
                return;
            }
            // 息屏后窗口已不可见，停止 60fps 逐字插值与重复重绘，避免悬浮窗在后台空转抢占 CPU；
            // 亮屏后自动恢复。
            if (!isScreenInteractive()) {
                frameLoopActive = false;
                handler.removeCallbacks(this);
                if (karaoke && playing && !hiding) handler.postDelayed(this, 500);
                return;
            }
            updateProgressFrame();
            if (karaoke && playing) {
                frameLoopActive = true;
                handler.postDelayed(this, 16);
            } else {
                frameLoopActive = false;
            }
        }
    };
    private final Runnable autoHideToolbar = new Runnable() {
        @Override
        public void run() {
            if (toolbarShown && !locked) hideToolbar();
        }
    };

    public DesktopLyricOverlay(Context context, Host host) {
        this.context = context;
        this.host = host;
        this.windowManager = (WindowManager) context.getSystemService(Context.WINDOW_SERVICE);
        this.density = context.getResources().getDisplayMetrics().density;
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        windowWidth();
        loadSavedYForOrientation();
    }

    public boolean isAttached() {
        return attached;
    }

    public void update(final PlaybackService.LyricState s) {
        if (s == null) return;
        handler.post(new Runnable() {
            @Override
            public void run() {
                boolean canShow = s.visible && host.hostCanDrawOverlays() && host.hostShouldShowOverlay();
                if (canShow) {
                    applyStateInternal(s);
                } else if (attached || hiding) {
                    // 应用回到前台时立即撤下悬浮窗，避免在应用界面内闪现；用户主动关闭时保留淡出动画
                    boolean appInForeground = !host.hostShouldShowOverlay();
                    hide(!appInForeground);
                }
            }
        });
    }

    /**
     * 横竖屏切换：重新读取当前方向的屏幕尺寸与对应方向的垂直位置记忆。
     * 水平方向继续由 Gravity.CENTER_HORIZONTAL + x=0 保证居中。
     */
    public void onConfigurationChanged() {
        handler.post(new Runnable() {
            @Override
            public void run() {
                int oldW = screenWidth;
                int oldH = screenHeight;
                windowWidth();
                loadSavedYForOrientation();
                if (windowParams == null || root == null || !attached) return;
                if (oldW == screenWidth && oldH == screenHeight) return;
                windowParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                windowParams.x = 0;
                windowParams.y = resolveY();
                windowParams.width = overlayWindowWidth();
                if (toolbarShown) {
                    hideToolbar();
                }
                try {
                    windowManager.updateViewLayout(root, windowParams);
                } catch (Exception ignored) {
                }
                renderedProgress = -1f;
                updateProgressFrame();
            }
        });
    }

    private void applyStateInternal(PlaybackService.LyricState s) {
        boolean firstShow = !attached;
        String newCurrent = s.current == null ? "" : s.current;
        String newTranslation = s.translation == null ? "" : s.translation;
        boolean textChanged = !TextUtils.equals(currentText, newCurrent);
        boolean transChanged = !TextUtils.equals(translationText, newTranslation);
        currentText = newCurrent;
        translationText = newTranslation;
        float newSize = Math.max(18f, Math.min(44f, s.fontSize * 0.76f));
        int newColor = safeColor(s.color);
        float newOpacity = Math.max(0.45f, Math.min(1f, s.opacity));
        boolean styleChanged = Math.abs(newSize - fontSizeSp) > 0.05f
                || highlightColor != newColor
                || Math.abs(newOpacity - opacity) > 0.005f;
        boolean showTransChanged = showTranslation != s.showTranslation;
        boolean playingChanged = playing != s.playing;
        boolean lockedChanged = locked != s.locked;
        boolean newKaraoke = s.hasKaraoke || s.lineDurationMs > 0;
        boolean progressiveChanged = karaoke != newKaraoke;
        int newDuration = Math.max(600, s.lineDurationMs);
        float incomingBase = Math.max(0f, Math.min(1f, s.progress));
        String incomingKey = s.progressKey == null ? "" : s.progressKey;
        boolean keyChanged = !TextUtils.equals(progressKey, incomingKey);
        long nowTick = SystemClock.elapsedRealtime();
        boolean resetProgressAnchor = firstShow || textChanged || keyChanged || playingChanged
                || progressiveChanged || newDuration != lineDurationMs || !s.playing || !newKaraoke;
        if (resetProgressAnchor) {
            baseProgress = incomingBase;
            progressStampMs = nowTick;
        } else {
            // 同一句、同一播放状态：原生端已按行时长 60fps 连续外推，JS 跨桥节拍偶有落后或抖动时不允许把进度往回拉，
            // 否则悬浮歌词高亮前沿会反复回跳；只有明确换句/seek（progressKey 变化）才重置基准。
            float predicted = baseProgress + Math.max(0L, nowTick - progressStampMs) / (float) lineDurationMs;
            predicted = Math.max(0f, Math.min(1f, predicted));
            if (incomingBase >= predicted - 0.012f) {
                baseProgress = incomingBase;
                progressStampMs = nowTick;
            }
        }
        fontSizeSp = newSize;
        highlightColor = newColor;
        opacity = newOpacity;
        showTranslation = s.showTranslation;
        playing = s.playing;
        locked = s.locked;
        karaoke = newKaraoke;
        lineDurationMs = newDuration;
        progressKey = incomingKey;

        if (!attached) {
            show();
        }
        if (root == null) return;
        if (hiding) {
            // 关闭动画尚未结束又立即重新开启：先解除退场监听再取消动画，避免旧动画的 onAnimationEnd 把新窗口移除
            hiding = false;
            root.animate().setListener(null);
            root.animate().cancel();
            root.setAlpha(1f);
            root.setScaleX(1f);
            root.setScaleY(1f);
            root.setTranslationY(0f);
        }
        if (firstShow) {
            applyColorsAndSize();
            if (currentView != null) {
                currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
                currentView.setProgress(baseProgress);
                currentView.setAlpha(1f);
                currentView.setTranslationY(0f);
                currentView.setScaleX(1f);
                currentView.setScaleY(1f);
                currentView.setVisibility(View.VISIBLE);
            }
            if (swapView != null) {
                swapView.animate().cancel();
                swapView.setVisibility(View.INVISIBLE);
                swapView.setAlpha(0f);
            }
            renderedProgress = -1f;
            updateTranslation(true, true);
            updatePlayPauseIcon();
            updateLockIcon();
            updateTranslateButton();
        } else {
            if (styleChanged) {
                applyColorsAndSize();
                if (!textChanged && currentView != null) {
                    currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
                }
                updateTranslateButton();
            }
            if (lockedChanged) applyLockState(false);
            if (textChanged) {
                transitionLine();
            }
            updateTranslation(transChanged || showTransChanged || styleChanged, false);
            if (playingChanged) updatePlayPauseIcon();
            if (lockedChanged) updateLockIcon();
            if (showTransChanged && !styleChanged) updateTranslateButton();
            if (progressiveChanged && !textChanged && currentView != null) {
                currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
            }
        }
        updateProgressFrame();
        syncFrameLoop();
    }

    /** 上/下句切换：旧句上移淡出，新句自下方滑入淡入，只操作歌词层，窗口尺寸保持固定不闪动。 */
    private void transitionLine() {
        if (currentView == null || swapView == null) return;
        final KaraokeTextView outgoing = currentView;
        final KaraokeTextView incoming = swapView;
        outgoing.animate().cancel();
        incoming.animate().cancel();
        outgoing.animate().setListener(null);
        outgoing.setVisibility(View.VISIBLE);
        float oldAlpha = outgoing.getAlpha();
        if (oldAlpha < 0.05f) {
            outgoing.setAlpha(1f);
            outgoing.setTranslationY(0f);
        } else {
            outgoing.setAlpha(oldAlpha);
        }
        incoming.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
        incoming.setProgress(0f);
        incoming.setVisibility(View.VISIBLE);
        incoming.setAlpha(0f);
        incoming.setTranslationY(dp(16));
        incoming.setScaleX(0.985f);
        incoming.setScaleY(0.985f);
        incoming.bringToFront();
        outgoing.animate()
                .alpha(0f)
                .translationY(-dp(18))
                .scaleX(0.985f)
                .scaleY(0.985f)
                .setDuration(260)
                .setInterpolator(new android.view.animation.AccelerateInterpolator(1.2f))
                .start();
        incoming.animate()
                .alpha(1f)
                .translationY(0f)
                .scaleX(1f)
                .scaleY(1f)
                .setDuration(340)
                .setInterpolator(new DecelerateInterpolator(1.7f))
                .start();
        swapView = outgoing;
        currentView = incoming;
        renderedProgress = -1f;
    }

    private void show() {
        if (attached || windowManager == null) return;
        windowWidth();
        loadSavedYForOrientation();
        buildViews();
        windowParams = new WindowManager.LayoutParams();
        windowParams.type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        windowParams.format = PixelFormat.TRANSLUCENT;
        // 关键：水平方向强制居中，x 始终为 0；不提供左右拖动入口
        windowParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        windowParams.width = overlayWindowWidth();
        windowParams.height = WindowManager.LayoutParams.WRAP_CONTENT;
        windowParams.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
        windowParams.x = 0;
        windowParams.y = resolveY();
        applyLockFlags();
        root.setAlpha(0f);
        root.setScaleX(0.94f);
        root.setScaleY(0.94f);
        root.setTranslationY(dp(18));
        try {
            windowManager.addView(root, windowParams);
            attached = true;
            hiding = false;
            root.animate()
                    .alpha(1f)
                    .scaleX(1f)
                    .scaleY(1f)
                    .translationY(0f)
                    .setDuration(340)
                    .setInterpolator(new OvershootInterpolator(0.9f))
                    .start();
            root.setHapticFeedbackEnabled(true);
        } catch (Exception ignored) {
            attached = false;
            root = null;
        }
    }

    private void hide(boolean animate) {
        if (!attached || root == null) return;
        if (!animate) {
            root.animate().setListener(null);
            root.animate().cancel();
            handler.removeCallbacks(autoHideToolbar);
            handler.removeCallbacks(frameRunnable);
            frameLoopActive = false;
            detachNow();
            return;
        }
        if (hiding) return;
        hiding = true;
        handler.removeCallbacks(autoHideToolbar);
        handler.removeCallbacks(frameRunnable);
        frameLoopActive = false;
        root.animate()
                .alpha(0f)
                .scaleX(0.96f)
                .scaleY(0.96f)
                .translationY(dp(14))
                .setDuration(180)
                .setInterpolator(new DecelerateInterpolator())
                .setListener(new AnimatorListenerAdapter() {
                    @Override
                    public void onAnimationEnd(Animator animation) {
                        detachNow();
                    }
                })
                .start();
    }

    private void detachNow() {
        try {
            if (root != null && root.getParent() != null) windowManager.removeView(root);
        } catch (Exception ignored) {
        }
        attached = false;
        hiding = false;
        toolbarShown = false;
        frameLoopActive = false;
        root = null;
        toolbar = null;
        lineStage = null;
        currentView = null;
        swapView = null;
        translationView = null;
        lockBtn = null;
        playBtn = null;
        transBtn = null;
        lastPlayingIcon = null;
        lastLockIcon = null;
        lastTranslateButtonState = null;
        handler.removeCallbacks(frameRunnable);
        handler.removeCallbacks(autoHideToolbar);
    }

    public void destroy() {
        handler.removeCallbacksAndMessages(null);
        if (attached) {
            try {
                if (root != null && root.getParent() != null) windowManager.removeViewImmediate(root);
            } catch (Exception ignored) {
            }
        }
        attached = false;
        root = null;
    }

    private void windowWidth() {
        try {
            if (windowManager != null) {
                Display display = windowManager.getDefaultDisplay();
                if (display != null) {
                    Point size = new Point();
                    display.getRealSize(size);
                    if (size.x > 0 && size.y > 0) {
                        screenWidth = size.x;
                        screenHeight = size.y;
                        return;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        DisplayMetrics dm = context.getResources().getDisplayMetrics();
        screenWidth = dm.widthPixels;
        screenHeight = dm.heightPixels;
    }

    private boolean isLandscape() {
        return screenWidth > screenHeight;
    }

    private void loadSavedYForOrientation() {
        savedY = prefs.getInt(isLandscape() ? PREF_Y_LANDSCAPE : PREF_Y_PORTRAIT, -1);
    }

    private void saveY() {
        if (windowParams == null) return;
        savedY = windowParams.y;
        prefs.edit().putInt(isLandscape() ? PREF_Y_LANDSCAPE : PREF_Y_PORTRAIT, windowParams.y).apply();
    }

    private int resolveY() {
        int minY = dp(28);
        int maxY = Math.max(minY, screenHeight - dp(150));
        if (savedY >= 0) return clamp(savedY, minY, maxY);
        return clamp((int) (screenHeight * 0.66f), minY, maxY);
    }

    private void buildViews() {
        root = new FrameLayout(context);
        root.setPadding(dp(2), dp(2), dp(2), dp(2));
        // 纯文字悬浮：去掉灰色毛玻璃底色、描边外框与投影，只保留带阴影的文字
        root.setBackground(null);
        root.setElevation(0f);
        root.setClipToPadding(false);

        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_HORIZONTAL);
        column.setPadding(dp(10), dp(6), dp(10), dp(8));

        toolbar = new LinearLayout(context);
        toolbar.setOrientation(LinearLayout.HORIZONTAL);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        // 控制栏只在用户点按歌词时临时展开，用轻量半透明底保证图标在任意壁纸上可见
        GradientDrawable tbBg = new GradientDrawable();
        tbBg.setColor(0x66000000);
        tbBg.setCornerRadius(dp(16));
        toolbar.setBackground(tbBg);
        toolbar.setPadding(dp(4), 0, dp(4), 0);
        toolbar.setAlpha(0f);
        toolbar.setVisibility(View.GONE);
        toolbar.setLayoutParams(new LinearLayout.LayoutParams(dp(272), 0));
        toolbar.setClipToPadding(false);

        toolbar.addView(makeToolbarIcon(R.drawable.ic_dl_font_dec, "缩小字号", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnFontDelta(-2);
                scheduleAutoHide();
                bounce(v);
            }
        }));
        transBtn = makeToolbarText("译", "翻译", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnToggleTranslation();
                scheduleAutoHide();
                bounce(v);
            }
        });
        toolbar.addView(transBtn);
        toolbar.addView(makeToolbarIcon(R.drawable.ic_dl_font_inc, "放大字号", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnFontDelta(2);
                scheduleAutoHide();
                bounce(v);
            }
        }));
        toolbar.addView(makeDivider());
        toolbar.addView(makeToolbarIcon(android.R.drawable.ic_media_previous, "上一首", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnControl("prev");
                bounce(v);
                scheduleAutoHide();
            }
        }));
        playBtn = makeToolbarIcon(android.R.drawable.ic_media_pause, "播放/暂停", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnControl("toggle");
                bounce(v);
                scheduleAutoHide();
            }
        });
        toolbar.addView(playBtn);
        toolbar.addView(makeToolbarIcon(android.R.drawable.ic_media_next, "下一首", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnControl("next");
                bounce(v);
                scheduleAutoHide();
            }
        }));
        toolbar.addView(makeDivider());
        lockBtn = makeToolbarIcon(R.drawable.ic_dl_unlock, "锁定桌面歌词", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                hideToolbar();
                host.hostOnToggleLocked();
            }
        });
        toolbar.addView(lockBtn);
        toolbar.addView(makeToolbarIcon(R.drawable.ic_dl_close, "关闭桌面歌词", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                host.hostOnToggleVisible();
            }
        }));
        column.addView(toolbar);

        FrameLayout contentWrap = new FrameLayout(context);
        LinearLayout lines = new LinearLayout(context);
        lines.setOrientation(LinearLayout.VERTICAL);
        lines.setGravity(Gravity.CENTER_HORIZONTAL);
        lines.setPadding(dp(8), dp(2), dp(8), dp(2));

        lineStage = new FrameLayout(context);
        lineStage.setClipChildren(false);
        lineStage.setClipToPadding(false);
        currentView = new KaraokeTextView(context);
        swapView = new KaraokeTextView(context);
        swapView.setVisibility(View.INVISIBLE);
        swapView.setAlpha(0f);
        lineStage.addView(swapView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        lineStage.addView(currentView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        lines.addView(lineStage, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, lineStageHeightPx()));

        translationView = new TextView(context);
        translationView.setMaxLines(1);
        translationView.setEllipsize(TextUtils.TruncateAt.END);
        translationView.setGravity(Gravity.CENTER);
        translationView.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.NORMAL));
        translationView.setShadowLayer(dp(3), 0, dp(1), 0x99000000);
        translationView.setPadding(0, dp(1), 0, 0);
        translationView.setVisibility(View.INVISIBLE);
        translationView.setAlpha(0f);
        lines.addView(translationView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, translationHeightPx()));

        contentWrap.addView(lines, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        column.addView(contentWrap, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(column, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        root.setOnTouchListener(new View.OnTouchListener() {
            private float downRawY;
            private int startY;
            private boolean dragging;
            private long downTime;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                if (locked) return false;
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downRawY = event.getRawY();
                        startY = windowParams.y;
                        dragging = false;
                        downTime = SystemClock.elapsedRealtime();
                        return true;
                    case MotionEvent.ACTION_MOVE: {
                        float dy = event.getRawY() - downRawY;
                        if (!dragging && Math.abs(dy) > dp(7)) {
                            dragging = true;
                            hideToolbar();
                            root.animate().scaleX(1.018f).scaleY(1.018f).setDuration(140).start();
                        }
                        if (dragging) {
                            // 只允许上下调整；x 永远保持 0，由系统的 CENTER_HORIZONTAL 自动居中
                            windowParams.x = 0;
                            windowParams.y = clamp(startY + (int) dy, dp(24), Math.max(dp(24), screenHeight - dp(120)));
                            try {
                                windowManager.updateViewLayout(root, windowParams);
                            } catch (Exception ignored) {
                            }
                        }
                        return true;
                    }
                    case MotionEvent.ACTION_UP:
                    case MotionEvent.ACTION_CANCEL: {
                        root.animate().scaleX(1f).scaleY(1f).setDuration(220).setInterpolator(new OvershootInterpolator(1.4f)).start();
                        if (dragging) {
                            windowParams.x = 0;
                            windowParams.y = clamp(windowParams.y, dp(24), Math.max(dp(24), screenHeight - dp(120)));
                            try {
                                windowManager.updateViewLayout(root, windowParams);
                            } catch (Exception ignored) {
                            }
                            saveY();
                            host.hostOnPositionChanged(0, windowParams.y);
                        } else if (SystemClock.elapsedRealtime() - downTime < 420) {
                            toggleToolbar();
                        }
                        return true;
                    }
                }
                return false;
            }
        });
    }

    private ImageView makeToolbarIcon(int resId, String desc, View.OnClickListener listener) {
        ImageView iv = new ImageView(context);
        iv.setImageResource(resId);
        iv.setColorFilter(0xFFFFFFFF);
        iv.setScaleType(ImageView.ScaleType.CENTER_INSIDE);
        iv.setPadding(dp(7), dp(7), dp(7), dp(7));
        iv.setContentDescription(desc);
        iv.setOnClickListener(listener);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(34), 1f);
        iv.setLayoutParams(lp);
        bindPress(iv);
        return iv;
    }

    private TextView makeToolbarText(String text, String desc, View.OnClickListener listener) {
        TextView tv = new TextView(context);
        tv.setText(text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(0xFFFFFFFF);
        tv.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        tv.setGravity(Gravity.CENTER);
        tv.setContentDescription(desc);
        tv.setOnClickListener(listener);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(34), 1f);
        tv.setLayoutParams(lp);
        bindPress(tv);
        return tv;
    }

    private View makeDivider() {
        View v = new View(context);
        v.setBackgroundColor(0x33FFFFFF);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(1), dp(16));
        lp.leftMargin = dp(3);
        lp.rightMargin = dp(3);
        v.setLayoutParams(lp);
        return v;
    }

    private void bindPress(final View v) {
        v.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View view, MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                    view.animate().scaleX(0.86f).scaleY(0.86f).setDuration(90).start();
                } else if (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
                    view.animate().scaleX(1f).scaleY(1f).setDuration(220).setInterpolator(new OvershootInterpolator(2f)).start();
                }
                return false;
            }
        });
    }

    private void bounce(View v) {
        v.animate().scaleX(0.9f).scaleY(0.9f).setDuration(70).withEndAction(new Runnable() {
            @Override
            public void run() {
                v.animate().scaleX(1f).scaleY(1f).setDuration(240).setInterpolator(new OvershootInterpolator(2f)).start();
            }
        }).start();
    }

    private void toggleToolbar() {
        if (locked) return;
        if (toolbarShown) hideToolbar();
        else showToolbar();
    }

    private void showToolbar() {
        if (toolbar == null || toolbarShown) return;
        toolbarShown = true;
        toolbar.animate().cancel();
        toolbar.setVisibility(View.VISIBLE);
        toolbar.setAlpha(0f);
        toolbar.setTranslationY(-dp(4));
        final int target = dp(38);
        ValueAnimator va = ValueAnimator.ofInt(0, target);
        va.setDuration(230);
        va.setInterpolator(new DecelerateInterpolator(1.5f));
        va.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override
            public void onAnimationUpdate(ValueAnimator animation) {
                if (toolbar == null) return;
                ViewGroup.LayoutParams lp = toolbar.getLayoutParams();
                lp.height = (Integer) animation.getAnimatedValue();
                toolbar.setLayoutParams(lp);
            }
        });
        va.start();
        toolbar.animate().alpha(1f).translationY(0f).setDuration(190).start();
        scheduleAutoHide();
    }

    private void hideToolbar() {
        if (toolbar == null || !toolbarShown) return;
        toolbarShown = false;
        handler.removeCallbacks(autoHideToolbar);
        toolbar.animate().cancel();
        final ViewGroup.LayoutParams lp0 = toolbar.getLayoutParams();
        final int startH = Math.max(0, lp0.height);
        ValueAnimator va = ValueAnimator.ofInt(startH, 0);
        va.setDuration(170);
        va.setInterpolator(new DecelerateInterpolator());
        va.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override
            public void onAnimationUpdate(ValueAnimator animation) {
                if (toolbar == null) return;
                ViewGroup.LayoutParams lp = toolbar.getLayoutParams();
                lp.height = (Integer) animation.getAnimatedValue();
                toolbar.setLayoutParams(lp);
            }
        });
        va.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (toolbar != null && !toolbarShown) {
                    toolbar.setVisibility(View.GONE);
                }
            }
        });
        va.start();
        toolbar.animate().alpha(0f).translationY(-dp(4)).setDuration(140).start();
    }

    private void scheduleAutoHide() {
        handler.removeCallbacks(autoHideToolbar);
        handler.postDelayed(autoHideToolbar, 3600);
    }

    private void applyLockFlags() {
        if (windowParams == null) return;
        int base = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
        if (locked) base |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        windowParams.flags = base;
        if (root != null && attached) {
            try {
                windowManager.updateViewLayout(root, windowParams);
            } catch (Exception ignored) {
            }
        }
    }

    private void applyLockState(boolean force) {
        if (windowParams == null) return;
        int base = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
        if (locked) base |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        if (windowParams.flags != base || force) {
            windowParams.flags = base;
            if (attached && root != null) {
                try {
                    windowManager.updateViewLayout(root, windowParams);
                } catch (Exception ignored) {
                }
            }
        }
        if (locked && toolbarShown) hideToolbar();
        updateLockIcon();
    }

    private float spToPx(float sp) {
        return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, Math.max(10f, sp),
                context.getResources().getDisplayMetrics());
    }

    private int lineStageHeightPx() {
        return (int) Math.ceil(spToPx(fontSizeSp) * 1.44f) + dp(4);
    }

    private int translationHeightPx() {
        return (int) Math.ceil(spToPx(Math.max(11f, fontSizeSp * 0.62f)) * 1.40f) + dp(2);
    }

    private int overlayWindowWidth() {
        return Math.max(dp(220), screenWidth - dp(20));
    }

    private void resizeViewHeight(View v, int height) {
        if (v == null) return;
        ViewGroup.LayoutParams lp = v.getLayoutParams();
        if (lp != null && lp.height != height) {
            lp.height = height;
            v.setLayoutParams(lp);
        }
    }

    /** 字号/颜色变化时才调用；绝不随 80ms 进度同步调用，避免反复 requestLayout 导致整窗闪动。 */
    private void applyColorsAndSize() {
        if (root == null) return;
        // 纯文字模式不绘制任何底色/描边，避免遮挡下方其他应用内容。
        if (lineStage != null) {
            resizeViewHeight(lineStage, lineStageHeightPx());
        }
        if (translationView != null) {
            translationView.setTextColor(withAlpha(highlightColor, 0.86f));
            translationView.setTextSize(TypedValue.COMPLEX_UNIT_SP, Math.max(11f, fontSizeSp * 0.62f));
            resizeViewHeight(translationView, translationHeightPx());
        }
        if (currentView != null) currentView.setProgressColor(highlightColor);
        if (swapView != null) swapView.setProgressColor(highlightColor);
    }

    private void updateTranslation(boolean contentChanged, boolean immediate) {
        if (translationView == null) return;
        if (contentChanged) translationView.setText(translationText);
        final boolean shouldShow = showTranslation && !TextUtils.isEmpty(translationText);
        if (immediate) {
            translationView.animate().cancel();
            translationView.setAlpha(shouldShow ? 0.86f : 0f);
            translationView.setTranslationY(0f);
            translationView.setVisibility(shouldShow ? View.VISIBLE : View.INVISIBLE);
            return;
        }
        if (!contentChanged) return;
        translationView.animate().cancel();
        if (shouldShow) {
            translationView.setVisibility(View.VISIBLE);
            translationView.setAlpha(0f);
            translationView.setTranslationY(dp(5));
            translationView.animate()
                    .alpha(0.86f)
                    .translationY(0f)
                    .setDuration(220)
                    .setInterpolator(new DecelerateInterpolator(1.4f))
                    .start();
        } else if (translationView.getVisibility() == View.VISIBLE) {
            translationView.animate()
                    .alpha(0f)
                    .translationY(dp(5))
                    .setDuration(160)
                    .setInterpolator(new android.view.animation.AccelerateInterpolator())
                    .withEndAction(new Runnable() {
                        @Override
                        public void run() {
                            if (translationView != null) translationView.setVisibility(View.INVISIBLE);
                        }
                    })
                    .start();
        }
    }

    private void updateLockIcon() {
        if (lockBtn == null) return;
        if (Boolean.valueOf(locked).equals(lastLockIcon)) return;
        lastLockIcon = locked;
        lockBtn.setImageResource(locked ? R.drawable.ic_dl_lock : R.drawable.ic_dl_unlock);
        lockBtn.setContentDescription(locked ? "解锁桌面歌词" : "锁定桌面歌词");
    }

    private void updatePlayPauseIcon() {
        if (playBtn == null) return;
        if (Boolean.valueOf(playing).equals(lastPlayingIcon)) return;
        lastPlayingIcon = playing;
        playBtn.setImageResource(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
    }

    private void updateTranslateButton() {
        if (transBtn == null) return;
        int state = showTranslation ? highlightColor : ~highlightColor;
        if (lastTranslateButtonState != null && lastTranslateButtonState == state) return;
        lastTranslateButtonState = state;
        transBtn.setTextColor(showTranslation ? highlightColor : 0x99FFFFFF);
        transBtn.setAlpha(showTranslation ? 1f : 0.62f);
    }

    private void updateProgressFrame() {
        if (currentView == null) return;
        if (!isScreenInteractive()) return;
        float value;
        if (!karaoke) {
            value = 1f;
        } else {
            float p = baseProgress;
            if (playing && lineDurationMs > 0) {
                long elapsed = Math.max(0L, SystemClock.elapsedRealtime() - progressStampMs);
                p += elapsed / (float) lineDurationMs;
            }
            value = Math.max(0f, Math.min(1f, p));
            // 网络/JS 节拍回传带来几毫秒抖动时避免高亮进度往回闪
            if (renderedProgress >= 0f && value < renderedProgress && renderedProgress - value < 0.04f) {
                value = renderedProgress;
            }
        }
        if (Math.abs(value - renderedProgress) > 0.0005f) {
            renderedProgress = value;
            currentView.setProgress(value);
        }
    }

    /** 播放中且为同步歌词时保持 60fps 进度插值；暂停或非同步歌词时停止轮询，避免无意义耗电。 */
    private void syncFrameLoop() {
        boolean need = attached && karaoke && playing && !hiding;
        if (!isScreenInteractive()) {
            // 息屏期间只保留低频亮屏探测，不进行 60fps 绘制
            if (need) {
                frameLoopActive = false;
                handler.removeCallbacks(frameRunnable);
                handler.postDelayed(frameRunnable, 500);
            } else if (frameLoopActive) {
                frameLoopActive = false;
                handler.removeCallbacks(frameRunnable);
            }
            return;
        }
        if (need) {
            if (!frameLoopActive) {
                frameLoopActive = true;
                handler.removeCallbacks(frameRunnable);
                handler.post(frameRunnable);
            }
        } else if (frameLoopActive) {
            frameLoopActive = false;
            handler.removeCallbacks(frameRunnable);
        }
    }

    private static int safeColor(String color) {
        try {
            if (color != null && !color.isEmpty()) {
                String c = color.trim();
                if (!c.startsWith("#")) c = "#" + c;
                if (c.length() == 7) return Color.parseColor(c) | 0xFF000000;
                return Color.parseColor(c);
            }
        } catch (Exception ignored) {
        }
        return Color.WHITE;
    }

    private static int withAlpha(int color, float factor) {
        int alpha = (int) (255 * Math.max(0f, Math.min(1f, factor)));
        return (alpha << 24) | (color & 0x00FFFFFF);
    }

    private int dp(float value) {
        return (int) (value * density + 0.5f);
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }
}
