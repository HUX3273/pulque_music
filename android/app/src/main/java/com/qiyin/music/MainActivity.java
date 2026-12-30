package com.qiyin.music;

import android.Manifest;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulqueNativePlugin.class);
        super.onCreate(savedInstanceState);
        configureWebView();
        requestRuntimePermissions();
    }

    /**
     * 从后台返回时 WebView 的绘制表面可能被系统释放，恢复瞬间先显示一帧空白（看起来像黑屏闪一下）。
     * 开启离屏预栅格化让 WebView 在不可见期间保留已渲染内容，配合与页面一致的窗口底色，
     * 返回前台即可直接复用上一帧而不是等 Chromium 重新出图。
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
                // 应用常驻后台播放音乐，禁止系统在后台把 WebView 渲染进程降为低优先级导致回前台卡顿/空白
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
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
        super.onPause();
        keepWebViewAlive();
    }

    @Override
    public void onResume() {
        super.onResume();
        keepWebViewAlive();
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
    }

    private void requestRuntimePermissions() {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{
                                Manifest.permission.READ_MEDIA_AUDIO,
                                Manifest.permission.POST_NOTIFICATIONS
                        },
                        1001
                );
            } else if (Build.VERSION.SDK_INT >= 29) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.READ_EXTERNAL_STORAGE},
                        1001
                );
            } else {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{
                                Manifest.permission.READ_EXTERNAL_STORAGE,
                                Manifest.permission.WRITE_EXTERNAL_STORAGE
                        },
                        1001
                );
            }
        } catch (Exception ignored) {
        }
    }
}
