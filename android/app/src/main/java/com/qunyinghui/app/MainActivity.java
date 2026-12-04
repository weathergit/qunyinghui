package com.qunyinghui.app;

import android.app.Activity;
import android.annotation.SuppressLint;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {

    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        web = new WebView(this);
        WebView.setWebContentsDebuggingEnabled(true);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new Bridge(), "NativeBridge");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    private void exitApp() {
        super.onBackPressed();
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript(
            "(typeof window.__onBack === 'function') ? window.__onBack() : false",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (!"true".equals(value)) exitApp();
                }
            }
        );
    }

    private void callJs(String cbId, String json) {
        final String script = "window.__qyhCb('" + cbId + "'," + JSONObject.quote(json) + ")";
        web.post(new Runnable() {
            @Override
            public void run() {
                web.evaluateJavascript(script, null);
            }
        });
    }

    private static String readAll(InputStream is) throws IOException {
        if (is == null) return "";
        StringBuilder sb = new StringBuilder();
        BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        String line;
        while ((line = br.readLine()) != null) sb.append(line).append('\n');
        br.close();
        return sb.toString();
    }

    public class Bridge {

        @JavascriptInterface
        public void store(String key, String value) {
            getSharedPreferences("qyh", MODE_PRIVATE).edit().putString(key, value).apply();
        }

        @JavascriptInterface
        public String load(String key, String def) {
            return getSharedPreferences("qyh", MODE_PRIVATE).getString(key, def);
        }

        @JavascriptInterface
        public void setTheme(final String theme) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Window w = getWindow();
                        boolean dark = "dark".equals(theme);
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                            w.setStatusBarColor(dark ? 0xFF0E1116 : 0xFFF4F1EA);
                            w.setNavigationBarColor(dark ? 0xFF141920 : 0xFFFFFFFF);
                        }
                        View decor = w.getDecorView();
                        int flags = decor.getSystemUiVisibility();
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            flags = dark
                                ? (flags & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                                : (flags | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            flags = dark
                                ? (flags & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
                                : (flags | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
                        }
                        decor.setSystemUiVisibility(flags);
                    } catch (Exception ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void chat(final String reqJson, final String cbId) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    String out;
                    try {
                        JSONObject req = new JSONObject(reqJson);
                        String base = req.optString("baseUrl", "https://api.deepseek.com");
                        if (!base.endsWith("/")) base = base + "/";
                        URL url = new URL(base + "chat/completions");

                        JSONObject body = new JSONObject();
                        String model = req.optString("model", "deepseek-flash");
                        body.put("model", model);
                        body.put("messages", new JSONArray(req.getString("messages")));
                        body.put("stream", false);
                        body.put("max_tokens", req.optInt("maxTokens", 800));
                        boolean thinking = req.optBoolean("thinking", false);
                        JSONObject thinkObj = new JSONObject();
                        thinkObj.put("type", thinking ? "enabled" : "disabled");
                        body.put("thinking", thinkObj);
                        if (!thinking) body.put("temperature", req.optDouble("temperature", 0.85));

                        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                        conn.setRequestMethod("POST");
                        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        conn.setRequestProperty("Authorization", "Bearer " + req.optString("apiKey", ""));
                        conn.setRequestProperty("Accept", "application/json");
                        conn.setConnectTimeout(20000);
                        conn.setReadTimeout(150000);
                        conn.setDoOutput(true);
                        OutputStream os = conn.getOutputStream();
                        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                        os.flush();
                        os.close();

                        int code = conn.getResponseCode();
                        String response = readAll(code >= 200 && code < 300
                            ? conn.getInputStream() : conn.getErrorStream());
                        if (code < 200 || code >= 300) {
                            String msg = response;
                            try {
                                JSONObject o = new JSONObject(response);
                                if (o.has("error")) {
                                    Object e = o.get("error");
                                    if (e instanceof JSONObject) msg = ((JSONObject) e).optString("message", response);
                                    else msg = String.valueOf(e);
                                }
                            } catch (Exception ignored) { }
                            throw new IOException("HTTP " + code + "：" + msg);
                        }

                        JSONObject obj = new JSONObject(response);
                        String content = "";
                        JSONArray choices = obj.optJSONArray("choices");
                        if (choices != null && choices.length() > 0) {
                            JSONObject message = choices.getJSONObject(0).optJSONObject("message");
                            if (message != null) content = message.optString("content", "");
                        }
                        JSONObject ok = new JSONObject();
                        ok.put("ok", true);
                        ok.put("content", content);
                        if (obj.has("usage")) ok.put("usage", obj.getJSONObject("usage"));
                        out = ok.toString();
                    } catch (Exception e) {
                        JSONObject err = new JSONObject();
                        try {
                            err.put("ok", false);
                            err.put("error", e.getMessage() == null ? e.toString() : e.getMessage());
                        } catch (Exception ignored) { }
                        out = err.toString();
                    }
                    callJs(cbId, out);
                }
            }).start();
        }
    }
}
