package com.qiyin.music;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.TextPaint;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.View;

/**
 * 桌面歌词单行控件：支持逐字卡拉 OK 进度着色、柔和阴影、超出自动省略。
 */
public class KaraokeTextView extends View {
    private final TextPaint basePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint hiPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint glowPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private String text = "";
    private float textSizePx = 24f;
    private int highlightColor = 0xFFFFFFFF;
    private float progress = 0f;
    private boolean karaoke = true;
    private boolean bold = true;

    public KaraokeTextView(Context context) {
        super(context);
        setLayerType(LAYER_TYPE_SOFTWARE, null);
        basePaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        hiPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        glowPaint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        basePaint.setLetterSpacing(0.02f);
        hiPaint.setLetterSpacing(0.02f);
        glowPaint.setLetterSpacing(0.02f);
        float density = getResources().getDisplayMetrics().density;
        float shadow = 5f * density;
        basePaint.setShadowLayer(shadow, 0, 1.5f * density, 0xB3000000);
        hiPaint.setShadowLayer(shadow, 0, 1.5f * density, 0xCC000000);
        glowPaint.setShadowLayer(shadow, 0, 1.5f * density, 0xCC000000);
    }

    public void setLyric(String value, float sizeSp, int color, boolean karaokeEnabled, boolean isBold) {
        String newText = value == null ? "" : value;
        float newSizePx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, Math.max(12f, sizeSp),
                getResources().getDisplayMetrics());
        boolean layoutChanged = !TextUtils.equals(this.text, newText)
                || Math.abs(this.textSizePx - newSizePx) > 0.1f
                || this.bold != isBold;
        this.text = newText;
        this.textSizePx = newSizePx;
        this.highlightColor = color;
        this.karaoke = karaokeEnabled;
        if (this.bold != isBold) {
            this.bold = isBold;
            int style = isBold ? Typeface.BOLD : Typeface.NORMAL;
            Typeface tf = Typeface.create(Typeface.DEFAULT, style);
            basePaint.setTypeface(tf);
            hiPaint.setTypeface(tf);
            glowPaint.setTypeface(tf);
        }
        // 只有文本/字号/字重变化才重新测量布局；颜色或卡拉 OK 标志变化仅重绘，避免闪烁
        if (layoutChanged) requestLayout();
        invalidate();
    }

    public void setProgress(float value) {
        float v = Math.max(0f, Math.min(1f, value));
        if (Math.abs(v - progress) < 0.0005f) return;
        progress = v;
        invalidate();
    }

    public void setProgressColor(int color) {
        if (highlightColor == color) return;
        highlightColor = color;
        invalidate();
    }

    private CharSequence fitted(TextPaint paint, int available) {
        CharSequence src = text == null ? "" : text;
        if (available <= 0) return src;
        if (paint.measureText(src.toString()) <= available) return src;
        return TextUtils.ellipsize(src, paint, available, TextUtils.TruncateAt.END);
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        basePaint.setTextSize(textSizePx);
        hiPaint.setTextSize(textSizePx);
        glowPaint.setTextSize(textSizePx);
        Paint.FontMetrics fm = basePaint.getFontMetrics();
        int lineHeight = (int) Math.ceil(fm.descent - fm.ascent) + dp(4);
        int desiredWidth = (int) Math.ceil(basePaint.measureText(text == null ? "" : text)) + dp(4);
        int wMode = MeasureSpec.getMode(widthMeasureSpec);
        int wSize = MeasureSpec.getSize(widthMeasureSpec);
        int width;
        if (wMode == MeasureSpec.UNSPECIFIED) width = desiredWidth;
        else if (wMode == MeasureSpec.AT_MOST) width = Math.min(desiredWidth, wSize);
        else width = wSize;
        int hMode = MeasureSpec.getMode(heightMeasureSpec);
        int hSize = MeasureSpec.getSize(heightMeasureSpec);
        int height = hMode == MeasureSpec.EXACTLY ? hSize : lineHeight;
        setMeasuredDimension(Math.max(0, width), Math.max(0, height));
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (text == null || text.isEmpty()) return;
        int available = getWidth() - getPaddingLeft() - getPaddingRight();
        if (available <= 0) return;
        basePaint.setTextSize(textSizePx);
        hiPaint.setTextSize(textSizePx);
        glowPaint.setTextSize(textSizePx);
        CharSequence shown = fitted(basePaint, available);
        Paint.FontMetrics fm = basePaint.getFontMetrics();
        float baseline = getPaddingTop() + (getHeight() - getPaddingTop() - getPaddingBottom() - (fm.descent - fm.ascent)) / 2f - fm.ascent;
        float textWidth = basePaint.measureText(shown.toString());
        float startX = getPaddingLeft() + (available - textWidth) / 2f;

        int hiAlpha = (highlightColor >>> 24) & 0xFF;
        basePaint.setColor(highlightColor);
        // 未演唱部分保持明显更暗的底色，让逐字渐亮的过程清晰可见
        basePaint.setAlpha((int) (hiAlpha * 0.36f));
        canvas.drawText(shown.toString(), startX, baseline, basePaint);

        hiPaint.setColor(highlightColor);
        hiPaint.setAlpha(hiAlpha);
        if (!karaoke) {
            canvas.drawText(shown.toString(), startX, baseline, hiPaint);
            return;
        }
        if (progress <= 0f) return;
        if (progress >= 0.999f) {
            canvas.drawText(shown.toString(), startX, baseline, hiPaint);
            return;
        }
        float clipRight = startX + textWidth * progress;
        canvas.save();
        canvas.clipRect(startX - dp(3), 0, clipRight, getHeight());
        canvas.drawText(shown.toString(), startX, baseline, hiPaint);
        canvas.restore();
        // 高亮前沿的柔和光晕，模拟逐字推进的发光笔锋
        float glowX = clipRight;
        glowPaint.setColor(highlightColor);
        glowPaint.setAlpha(Math.min(255, (int) (hiAlpha * 0.42f)));
        canvas.save();
        canvas.clipRect(glowX - dp(11), 0, glowX + dp(3), getHeight());
        canvas.drawText(shown.toString(), startX, baseline, glowPaint);
        canvas.restore();
    }

    private int dp(float value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }
}
