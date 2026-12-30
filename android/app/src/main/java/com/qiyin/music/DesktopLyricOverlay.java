package com.qiyin.music;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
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
 * - 深色毛玻璃质感圆角卡片 + 逐字卡拉 OK 高亮 + 翻译 + 下一句
 * - 点击展开/自动收起工具栏（上一首/播放暂停/下一首/翻译/字号/锁定/关闭）
 * - 拖拽跟手、边缘吸附、位置记忆、弹簧入场/退场、锁定时点击穿透
 */
public class DesktopLyricOverlay {
    public interface Host {
        Context hostContext();
        boolean hostCanDrawOverlays();
        void hostOnToggleVisible();
        void hostOnToggleLocked();
        void hostOnToggleTranslation();
        void hostOnFontDelta(int delta);
        void hostOnControl(String action);
        void hostOnPositionChanged(int x, int y);
    }

    private static final String PREFS = "qiyin_desktop_lyric_pos";
    private final Context context;
    private final Host host;
    private final WindowManager windowManager;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final float density;

    private FrameLayout root;
    private LinearLayout toolbar;
    private ImageView lockBtn;
    private ImageView playBtn;
    private TextView transBtn;
    private KaraokeTextView currentView;
    private TextView translationView;
    private TextView nextView;
    private WindowManager.LayoutParams windowParams;
    private boolean attached = false;
    private boolean hiding = false;
    private boolean toolbarShown = false;
    private boolean locked = false;
    private boolean playing = false;
    private boolean showTranslation = true;
    private boolean karaoke = false;
    private boolean animateNextLyric = false;

    private String currentText = "";
    private String translationText = "";
    private String nextText = "";
    private int highlightColor = Color.WHITE;
    private float fontSizeSp = 26f;
    private float opacity = 0.92f;
    private float baseProgress = 0f;
    private long progressStampMs = 0L;
    private int lineDurationMs = 0;
    private float renderedProgress = -1f;

    private int savedX = -1;
    private int savedY = -1;
    private int screenWidth;
    private int screenHeight;

    private final Runnable frameRunnable = new Runnable() {
        @Override
        public void run() {
            if (!attached) return;
            updateProgressFrame();
            if (karaoke && playing) {
                handler.postDelayed(this, 32);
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
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        savedX = sp.getInt("x", -1);
        savedY = sp.getInt("y", -1);
    }

    public boolean isAttached() {
        return attached;
    }

    public void update(final PlaybackService.LyricState s) {
        if (s == null) return;
        handler.post(new Runnable() {
            @Override
            public void run() {
                if (s.visible && host.hostCanDrawOverlays()) {
                    applyStateInternal(s);
                } else if (attached) {
                    hide(true);
                }
            }
        });
    }

    private void applyStateInternal(PlaybackService.LyricState s) {
        boolean firstShow = !attached;
        boolean textChanged = !TextUtils.equals(currentText, s.current == null ? "" : s.current);
        boolean transChanged = !TextUtils.equals(translationText, s.translation == null ? "" : s.translation);
        boolean nextChanged = !TextUtils.equals(nextText, s.next == null ? "" : s.next);
        currentText = s.current == null ? "" : s.current;
        translationText = s.translation == null ? "" : s.translation;
        nextText = s.next == null ? "" : s.next;
        float newSize = Math.max(18f, Math.min(44f, s.fontSize * 0.76f));
        boolean styleChanged = Math.abs(newSize - fontSizeSp) > 0.05f || highlightColor != safeColor(s.color) || opacity != s.opacity;
        fontSizeSp = newSize;
        highlightColor = safeColor(s.color);
        opacity = Math.max(0.45f, Math.min(1f, s.opacity));
        showTranslation = s.showTranslation;
        playing = s.playing;
        locked = s.locked;
        karaoke = s.hasKaraoke;
        lineDurationMs = Math.max(600, s.lineDurationMs);
        baseProgress = Math.max(0f, Math.min(1f, s.progress));
        progressStampMs = SystemClock.elapsedRealtime();

        if (!attached) {
            show();
        }
        if (root == null) return;
        if (firstShow) {
            // 重新创建窗口后子视图是全新的，必须把当前行/翻译/下一行完整写入
            textChanged = true;
            transChanged = true;
            nextChanged = true;
        }
        if (hiding) {
            // 关闭动画尚未结束又立即重新开启：取消退场，直接恢复到显示态
            hiding = false;
            root.animate().cancel();
            root.setAlpha(1f);
            root.setScaleX(1f);
            root.setScaleY(1f);
            root.setTranslationY(0f);
        }
        applyLockState(false);
        applyColorsAndSize();
        if (textChanged) {
            currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
            animateLineIn(currentView);
        } else if (styleChanged) {
            currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
        }
        if (transChanged) {
            translationView.setText(translationText);
            if (!TextUtils.isEmpty(translationText)) fadeIn(translationView);
        }
        if (nextChanged) {
            nextView.setText(nextText);
            if (!TextUtils.isEmpty(nextText)) fadeIn(nextView);
        }
        translationView.setTextSize(TypedValue.COMPLEX_UNIT_SP, Math.max(11f, fontSizeSp * 0.62f));
        nextView.setTextSize(TypedValue.COMPLEX_UNIT_SP, Math.max(12f, fontSizeSp * 0.68f));
        translationView.setVisibility(showTranslation && !TextUtils.isEmpty(translationText) ? View.VISIBLE : View.GONE);
        nextView.setVisibility(TextUtils.isEmpty(nextText) ? View.GONE : View.VISIBLE);
        nextView.setAlpha(0.72f);
        updatePlayPauseIcon();
        updateLockIcon();
        updateTranslateButton();
        renderedProgress = -1f;
        updateProgressFrame();
        restartFrameLoop();
    }

    private void show() {
        if (attached || windowManager == null) return;
        buildViews();
        windowWidth();
        windowParams = new WindowManager.LayoutParams();
        windowParams.type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        windowParams.format = PixelFormat.TRANSLUCENT;
        windowParams.gravity = Gravity.TOP | Gravity.START;
        windowParams.width = Math.max(dp(220), screenWidth - dp(24));
        windowParams.height = WindowManager.LayoutParams.WRAP_CONTENT;
        windowParams.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
        int defaultY = (int) (screenHeight * 0.66f);
        windowParams.x = savedX >= 0 ? clamp(savedX, 0, Math.max(0, screenWidth - windowParams.width)) : dp(12);
        windowParams.y = savedY >= 0 ? clamp(savedY, dp(36), Math.max(dp(36), screenHeight - dp(160))) : defaultY;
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
        if (hiding) return;
        hiding = true;
        handler.removeCallbacks(autoHideToolbar);
        handler.removeCallbacks(frameRunnable);
        if (!animate) {
            detachNow();
            return;
        }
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
        root = null;
        toolbar = null;
        currentView = null;
        translationView = null;
        nextView = null;
        lockBtn = null;
        playBtn = null;
        transBtn = null;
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
        android.util.DisplayMetrics dm = context.getResources().getDisplayMetrics();
        screenWidth = dm.widthPixels;
        screenHeight = dm.heightPixels;
    }

    private void buildViews() {
        windowWidth();
        root = new FrameLayout(context);
        root.setPadding(dp(2), dp(2), dp(2), dp(2));
        GradientDrawable bg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{blendAlpha(0xF2141924, opacity), blendAlpha(0xEA080B11, opacity)});
        bg.setCornerRadius(dp(22));
        bg.setStroke(dp(1), 0x2EFFFFFF);
        root.setBackground(bg);
        root.setElevation(dp(16));
        root.setClipToPadding(false);

        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(dp(14), dp(6), dp(14), dp(10));

        toolbar = new LinearLayout(context);
        toolbar.setOrientation(LinearLayout.HORIZONTAL);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable tbBg = new GradientDrawable();
        tbBg.setColor(0x52000000);
        tbBg.setCornerRadius(dp(16));
        toolbar.setBackground(tbBg);
        toolbar.setPadding(dp(4), 0, dp(4), 0);
        toolbar.setAlpha(0f);
        toolbar.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0));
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
        lines.setPadding(dp(8), dp(2), dp(8), dp(2));

        currentView = new KaraokeTextView(context);
        currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
        lines.addView(currentView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        translationView = new TextView(context);
        translationView.setMaxLines(1);
        translationView.setEllipsize(TextUtils.TruncateAt.END);
        translationView.setGravity(Gravity.CENTER);
        translationView.setTextColor(0xD9FFFFFF);
        translationView.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.NORMAL));
        translationView.setShadowLayer(dp(3), 0, dp(1), 0x99000000);
        translationView.setPadding(0, dp(1), 0, 0);
        LinearLayout.LayoutParams transLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lines.addView(translationView, transLp);

        nextView = new TextView(context);
        nextView.setMaxLines(1);
        nextView.setEllipsize(TextUtils.TruncateAt.END);
        nextView.setGravity(Gravity.CENTER);
        nextView.setTextColor(0xB3FFFFFF);
        nextView.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.NORMAL));
        nextView.setShadowLayer(dp(3), 0, dp(1), 0x99000000);
        nextView.setPadding(0, dp(2), 0, 0);
        lines.addView(nextView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        contentWrap.addView(lines);
        column.addView(contentWrap, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(column, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        root.setOnTouchListener(new View.OnTouchListener() {
            private float downRawX, downRawY;
            private int startX, startY;
            private boolean dragging;
            private long downTime;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                if (locked) return false;
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downRawX = event.getRawX();
                        downRawY = event.getRawY();
                        startX = windowParams.x;
                        startY = windowParams.y;
                        dragging = false;
                        downTime = SystemClock.elapsedRealtime();
                        return true;
                    case MotionEvent.ACTION_MOVE: {
                        float dx = event.getRawX() - downRawX;
                        float dy = event.getRawY() - downRawY;
                        if (!dragging && (Math.abs(dx) > dp(7) || Math.abs(dy) > dp(7))) {
                            dragging = true;
                            hideToolbar();
                            root.animate().scaleX(1.018f).scaleY(1.018f).setDuration(140).start();
                            root.setElevation(dp(26));
                        }
                        if (dragging) {
                            int maxX = Math.max(0, screenWidth - windowParams.width);
                            windowParams.x = clamp(startX + (int) dx, 0, maxX);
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
                        root.setElevation(dp(16));
                        if (dragging) {
                            snapToEdge();
                            host.hostOnPositionChanged(windowParams.x, windowParams.y);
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

    private void snapToEdge() {
        if (root == null || windowParams == null) return;
        int maxX = Math.max(0, screenWidth - windowParams.width);
        int margin = dp(8);
        int targetX = windowParams.x + windowParams.width / 2 < screenWidth / 2 ? margin : Math.max(0, maxX - margin);
        ValueAnimator animator = ValueAnimator.ofInt(windowParams.x, targetX);
        animator.setDuration(240);
        animator.setInterpolator(new DecelerateInterpolator(1.6f));
        animator.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override
            public void onAnimationUpdate(ValueAnimator animation) {
                if (!attached || root == null) return;
                windowParams.x = (Integer) animation.getAnimatedValue();
                try {
                    windowManager.updateViewLayout(root, windowParams);
                } catch (Exception ignored) {
                }
            }
        });
        animator.start();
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
        final ViewGroup.LayoutParams lp0 = toolbar.getLayoutParams();
        final int startH = lp0.height;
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

    private void applyColorsAndSize() {
        if (root == null) return;
        GradientDrawable bg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[]{blendAlpha(0xF2141924, opacity), blendAlpha(0xEA080B11, opacity)});
        bg.setCornerRadius(dp(22));
        bg.setStroke(dp(1), 0x2EFFFFFF);
        root.setBackground(bg);
        if (currentView != null) {
            currentView.setLyric(currentText, fontSizeSp, highlightColor, karaoke, true);
            currentView.setProgressColor(highlightColor);
        }
        if (translationView != null) {
            translationView.setTextColor(withAlpha(highlightColor, 0.86f));
            translationView.setTextSize(TypedValue.COMPLEX_UNIT_SP, Math.max(11f, fontSizeSp * 0.62f));
        }
        if (nextView != null) {
            nextView.setTextColor(withAlpha(highlightColor, 0.66f));
            nextView.setTextSize(TypedValue.COMPLEX_UNIT_SP, Math.max(12f, fontSizeSp * 0.68f));
        }
    }

    private void updateLockIcon() {
        if (lockBtn == null) return;
        lockBtn.setImageResource(locked ? R.drawable.ic_dl_lock : R.drawable.ic_dl_unlock);
        lockBtn.setContentDescription(locked ? "解锁桌面歌词" : "锁定桌面歌词");
    }

    private void updatePlayPauseIcon() {
        if (playBtn == null) return;
        playBtn.setImageResource(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play);
    }

    private void updateTranslateButton() {
        if (transBtn == null) return;
        transBtn.setTextColor(showTranslation ? highlightColor : 0x99FFFFFF);
        transBtn.setAlpha(showTranslation ? 1f : 0.62f);
    }

    private void animateLineIn(View v) {
        if (v == null) return;
        v.animate().cancel();
        v.setAlpha(0f);
        v.setTranslationY(dp(10));
        v.animate()
                .alpha(1f)
                .translationY(0f)
                .setDuration(300)
                .setInterpolator(new DecelerateInterpolator(1.6f))
                .start();
    }

    private void fadeIn(View v) {
        if (v == null) return;
        v.setAlpha(0f);
        v.animate().alpha(1f).setDuration(260).start();
    }

    private void updateProgressFrame() {
        if (currentView == null) return;
        float value;
        if (!karaoke) {
            value = 1f;
        } else {
            float p = baseProgress;
            if (playing && lineDurationMs > 0) {
                long elapsed = SystemClock.elapsedRealtime() - progressStampMs;
                p += elapsed / (float) lineDurationMs;
            }
            value = Math.max(0f, Math.min(1f, p));
        }
        if (Math.abs(value - renderedProgress) > 0.0008f) {
            renderedProgress = value;
            currentView.setProgress(value);
        }
    }

    private void restartFrameLoop() {
        handler.removeCallbacks(frameRunnable);
        if (attached) handler.postDelayed(frameRunnable, 32);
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

    private static int blendAlpha(int color, float opacity) {
        int alpha = (int) (Color.alpha(color) * Math.max(0.45f, Math.min(1f, opacity)));
        return (alpha << 24) | (color & 0x00FFFFFF);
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
