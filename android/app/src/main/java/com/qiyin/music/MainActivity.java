package com.qiyin.music;

import android.Manifest;
import android.os.Build;
import android.os.Bundle;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PulqueNativePlugin.class);
        super.onCreate(savedInstanceState);
        requestRuntimePermissions();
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
