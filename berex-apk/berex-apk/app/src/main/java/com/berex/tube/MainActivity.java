package com.berex.tube;

import android.content.SharedPreferences;
import android.os.PowerManager;
import android.Manifest;
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.speech.RecognizerIntent;
import android.util.Base64;
import android.util.Rational;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private static final int PICK_FILES = 1, ASK_MIC = 2, ASK_STORAGE = 3, PICK_STATUS = 4, PICK_STATUS_BUSINESS = 5, ASK_NOTIFY = 6, HEAR = 7;

    private WebView web;
    private LocalServer server;
    private String base;
    private boolean loaded;
    private String sharedUrl;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest micRequest;
    private View fullView;
    private WebChromeClient.CustomViewCallback fullCallback;
    private volatile boolean videoPlaying;
    private boolean stopped;
    private PageRadio pageRadio;
    private Statuses statuses;
    private Announcer announcer;
    private boolean alarmPending;
    private final Runnable alarmOver = () -> overLockScreen(false);

    /** Para el WebView la pantalla sigue "visible": así no corta la música al apagarse. */
    static class BackgroundWebView extends WebView {
        BackgroundWebView(Context context) { super(context); }
        @Override protected void onWindowVisibilityChanged(int visibility) {
            super.onWindowVisibilityChanged(View.VISIBLE);
        }
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new BackgroundWebView(this);
        if (Build.VERSION.SDK_INT >= 26) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setBackgroundColor(0xFF07090D);
        setContentView(web);
        pageRadio = new PageRadio(this, new PageRadio.Listener() {
            @Override public void found(String url) { station(url); }
            @Override public void closed() { station(""); }
        });

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        statuses = new Statuses(this);
        announcer = new Announcer(this, (id, ok) -> runOnUiThread(() ->
                web.evaluateJavascript("window.berexSpoke && berexSpoke(" + id + "," + ok + ")", null)));
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());

        String token = UUID.randomUUID().toString();
        server = new LocalServer(new PhoneEngine(this), path -> getAssets().open("web/" + path),
                new File(getCacheDir(), "downloads"), token);
        try {
            base = "http://127.0.0.1:" + server.start(3717);
        } catch (IOException e) {
            Toast.makeText(this, "No se pudo iniciar la aplicación.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        CookieManager.getInstance().setCookie(base, "bk=" + token + "; Path=/; SameSite=Strict");
        readShare(getIntent());
        readAlarm(getIntent());
        web.loadUrl(base + "/");

        watchUpdates();
        KeepAliveService.commands = this::command;
        Intent keep = new Intent(this, KeepAliveService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(keep); else startService(keep);
        if (Build.VERSION.SDK_INT <= 28 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, ASK_STORAGE);
        }
    }

    private void station(String url) {
        web.evaluateJavascript("window.berexStation && berexStation(" + JSONObject.quote(url) + ")", null);
    }

    /** Programa la revisión de versiones y pide permiso para avisar (Android 13 o más). */
    private void watchUpdates() {
        Updates.schedule(this);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFY);
        } else {
            askAlwaysAwake();
        }
    }

    /** Una sola vez: sin ahorro de batería para esta app, el aviso llega a tiempo con la app cerrada. */
    private void askAlwaysAwake() {
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        SharedPreferences saved = getSharedPreferences("updates", MODE_PRIVATE);
        if (power == null || power.isIgnoringBatteryOptimizations(getPackageName()) || saved.getBoolean("askedBattery", false)) return;
        saved.edit().putBoolean("askedBattery", true).apply();
        try {
            startActivity(new Intent("android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Quita el ahorro de batería a BEREX TUBE para recibir los avisos a tiempo.", Toast.LENGTH_LONG).show();
        }
    }

    private void command(String name) {
        // la radio que suena desde su página solo se puede detener cerrándola
        if ("pause".equals(name)) runOnUiThread(() -> {
            if (pageRadio.active()) { pageRadio.stop(); station(""); }
        });
        runOnUiThread(() -> web.evaluateJavascript("window.berexMedia && berexMedia(" + JSONObject.quote(name) + ")", null));
    }

    /* ---------- ventana flotante ---------- */
    private void floatWindow() {
        if (Build.VERSION.SDK_INT >= 26 && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            web.evaluateJavascript("window.berexPip && berexPip(true)", null);
            try {
                enterPictureInPictureMode(new PictureInPictureParams.Builder().setAspectRatio(new Rational(16, 9)).build());
                return;
            } catch (IllegalStateException | IllegalArgumentException ignored) { }
            web.evaluateJavascript("window.berexPip && berexPip(false)", null);
        }
        Toast.makeText(this, "Este celular no permite la ventana flotante.", Toast.LENGTH_LONG).show();
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (videoPlaying && fullView == null) floatWindow();
    }

    @Override public void onPictureInPictureModeChanged(boolean floating, Configuration config) {
        super.onPictureInPictureModeChanged(floating, config);
        web.evaluateJavascript("window.berexPip && berexPip(" + floating + ")", null);
        // Si se cerró la ventanita con la X, se pausa el video.
        if (!floating) web.postDelayed(() -> { if (stopped) command("pause"); }, 400);
    }

    @Override protected void onStart() {
        super.onStart();
        stopped = false;
    }

    @Override protected void onStop() {
        stopped = true;
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (announcer != null) announcer.release();
        KeepAliveService.commands = null;
        if (pageRadio != null) pageRadio.stop();
        stopService(new Intent(this, KeepAliveService.class));
        if (server != null) server.stop();
        web.destroy();
        super.onDestroy();
    }

    /* ---------- "Compartir" desde YouTube, TikTok, etc. ---------- */
    private void readShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        Matcher m = Pattern.compile("https?://\\S+").matcher(String.valueOf(intent.getStringExtra(Intent.EXTRA_TEXT)));
        if (m.find()) sharedUrl = m.group();
    }

    private void sendShare() {
        if (!loaded || sharedUrl == null) return;
        web.evaluateJavascript("window.berexShare && berexShare(" + JSONObject.quote(sharedUrl) + ")", null);
        sharedUrl = null;
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        readShare(intent);
        sendShare();
        readAlarm(intent);
        sendAlarm();
    }

    /* ---------- despertador ---------- */
    private void readAlarm(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(Alarm.EXTRA, false)) return;
        intent.removeExtra(Alarm.EXTRA);
        alarmPending = true;
        overLockScreen(true);
        web.removeCallbacks(alarmOver);
        web.postDelayed(alarmOver, 10 * 60 * 1000L);
    }

    private void sendAlarm() {
        if (!loaded || !alarmPending) return;
        alarmPending = false;
        String source = Alarm.saved(this).getString("source", "radio");
        web.evaluateJavascript("window.berexAlarm && berexAlarm(" + JSONObject.quote(source) + ")", null);
    }

    /** Solo mientras suena el despertador la app se muestra sin desbloquear. */
    private void overLockScreen(boolean on) {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(on);
            setTurnScreenOn(on);
        } else {
            int flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            if (on) getWindow().addFlags(flags);
            else getWindow().clearFlags(flags);
        }
    }

    /* ---------- botón atrás: vuelve dentro de la app y no corta la música ---------- */
    @Override public void onBackPressed() {
        if (pageRadio.showing()) {
            pageRadio.hide(); // la radio sigue sonando
            return;
        }
        if (fullView != null) {
            web.evaluateJavascript("window.berexBack && berexBack()", null);
            leaveFullScreen();
            return;
        }
        web.evaluateJavascript("!!(window.berexBack && berexBack())", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    private void leaveFullScreen() {
        if (fullView == null) return;
        ((ViewGroup) fullView.getParent()).removeView(fullView);
        fullView = null;
        web.setVisibility(View.VISIBLE);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        fullCallback.onCustomViewHidden();
    }

    private class Pages extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if ("127.0.0.1".equals(url.getHost())) return false;
            try { startActivity(new Intent(Intent.ACTION_VIEW, url)); } catch (ActivityNotFoundException ignored) { }
            return true;
        }

        @Override public void onPageFinished(WebView view, String url) {
            loaded = true;
            sendShare();
            sendAlarm();
        }
    }

    private class Chrome extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            String[] asked = params.getAcceptTypes(); // fotos para "Poner foto"; si no, audio y video
            boolean pictures = asked.length > 0 && asked[0].startsWith("image/");
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, pictures ? new String[]{"image/*"} : new String[]{"audio/*", "video/*"})
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(pick, PICK_FILES);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
            return true;
        }

        @Override public void onPermissionRequest(PermissionRequest request) {
            for (String resource : request.getResources()) {
                if (!PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) continue;
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{resource});
                } else {
                    micRequest = request;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, ASK_MIC);
                }
                return;
            }
            request.deny();
        }

        @Override public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullView != null) { callback.onCustomViewHidden(); return; }
            fullView = view;
            fullCallback = callback;
            view.setBackgroundColor(0xFF07090D);
            addContentView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            web.setVisibility(View.INVISIBLE);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        }

        @Override public void onHideCustomView() { leaveFullScreen(); }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == HEAR) {
            ArrayList<String> heard = result == RESULT_OK && data != null ? data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) : null;
            String first = heard == null || heard.isEmpty() ? "" : heard.get(0);
            web.evaluateJavascript("window.berexHeard && berexHeard(" + JSONObject.quote(first) + ")", null);
            return;
        }
        if (request == PICK_STATUS || request == PICK_STATUS_BUSINESS) {
            if (result == RESULT_OK && data != null && data.getData() != null) {
                sendStatuses(data.getData(), request == PICK_STATUS_BUSINESS);
            }
            return;
        }
        if (request != PICK_FILES || fileCallback == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null) {
                files = new Uri[many.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                files = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(files);
        fileCallback = null;
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request != ASK_MIC || micRequest == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            micRequest.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            micRequest.deny();
        }
        micRequest = null;
    }

    /* ---------- estados de WhatsApp ---------- */
    private void sendStatuses(Uri allowed, boolean business) {
        new Thread(() -> {
            String reply;
            try {
                boolean wrong = allowed != null && !statuses.allow(allowed, business);
                JSONObject data = statuses.load();
                if (wrong) data.put("error", "En esa carpeta no están los estados. Toca Conectar y elige la carpeta .Statuses.");
                reply = data.toString();
            } catch (Exception e) {
                reply = "{\"connected\":false,\"items\":[],\"error\":\"No se pudo leer la carpeta de estados.\"}";
            }
            String json = reply;
            runOnUiThread(() -> web.evaluateJavascript("window.berexStatuses && berexStatuses(" + json + ")", null));
        }).start();
    }

    /* ---------- guardar en Descargas del celular ---------- */
    private class Bridge {
        /** true si la conexión es de datos móviles (o un WiFi marcado como limitado). */
        @JavascriptInterface public boolean mobileData() {
            android.net.ConnectivityManager net = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            return net != null && net.isActiveNetworkMetered();
        }

        @JavascriptInterface public void share(String text) {
            Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
            runOnUiThread(() -> startActivity(Intent.createChooser(send, "Compartir BEREX TUBE")));
        }

        @JavascriptInterface public String clipboard() {
            ClipboardManager manager = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            ClipData clip = manager.getPrimaryClip();
            return clip == null || clip.getItemCount() == 0 ? "" : String.valueOf(clip.getItemAt(0).coerceToText(MainActivity.this));
        }

        @JavascriptInterface public void media(boolean playing, String title, boolean video) {
            videoPlaying = playing && video;
            KeepAliveService.update(playing, title);
        }

        @JavascriptInterface public void mediaInfo(String artist, String art, double position, double duration, double speed) {
            KeepAliveService.details(artist, art, position, duration, speed);
        }

        @JavascriptInterface public void openStation(String address, String name, boolean findAudio) {
            runOnUiThread(() -> pageRadio.open(address, name, findAudio));
        }

        @JavascriptInterface public void showStation() {
            runOnUiThread(pageRadio::show);
        }

        @JavascriptInterface public void closeStation() {
            runOnUiThread(pageRadio::stop);
        }

        @JavascriptInterface public void statusLoad() {
            sendStatuses(null, false);
        }

        @JavascriptInterface public void statusAllow(boolean business) {
            runOnUiThread(() -> {
                try {
                    startActivityForResult(Statuses.picker(business), business ? PICK_STATUS_BUSINESS : PICK_STATUS);
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, "Este celular no permite elegir carpetas.", Toast.LENGTH_LONG).show();
                }
            });
        }

        /** Modo carro: la pantalla no se apaga mientras está abierto. */
        @JavascriptInterface public void keepScreenOn(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        /** Abre el micrófono de Google; lo que se diga vuelve a la pantalla. */
        @JavascriptInterface public void listen() {
            runOnUiThread(() -> {
                Intent ask = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-PE")
                        .putExtra(RecognizerIntent.EXTRA_PROMPT, "Di tu orden");
                try {
                    startActivityForResult(ask, HEAR);
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, "Este celular no tiene reconocimiento de voz.", Toast.LENGTH_LONG).show();
                    web.evaluateJavascript("window.berexHeard && berexHeard('')", null);
                }
            });
        }

        @JavascriptInterface public String alarmState() {
            return Alarm.state(MainActivity.this);
        }

        @JavascriptInterface public String alarmSet(int hour, int minute, String source) {
            return Alarm.set(MainActivity.this, hour, minute, source);
        }

        @JavascriptInterface public void alarmOff() {
            Alarm.off(MainActivity.this);
        }

        /** La app ya está sonando: se calla el tono. */
        @JavascriptInterface public void alarmQuiet() {
            Alarm.quiet(MainActivity.this);
        }

        /** No se pudo poner la radio: vuelve el tono. */
        @JavascriptInterface public void alarmRing() {
            Alarm.ring(MainActivity.this);
        }

        @JavascriptInterface public void alarmDone() {
            Alarm.quiet(MainActivity.this);
            runOnUiThread(() -> overLockScreen(false));
        }

        @JavascriptInterface public void speak(String text, int id) {
            runOnUiThread(() -> announcer.speak(text, id));
        }

        /** La frase de un spot como archivo de audio; la pantalla le pone los efectos. */
        @JavascriptInterface public void spotVoice(String text, double pitch, double speed, int id) {
            String job = "00000000-0000-0000-0000-000000000058", name = "spot" + id + ".wav";
            File folder = new File(new File(getCacheDir(), "downloads"), job);
            folder.mkdirs();
            runOnUiThread(() -> announcer.toFile(text, (float) pitch, (float) speed, new File(folder, name), id,
                    (done, ok) -> runOnUiThread(() -> web.evaluateJavascript("window.berexSpotFile && berexSpotFile(" + done + ","
                            + JSONObject.quote(ok ? "/files/" + job + "/" + name : "") + ")", null))));
        }

        @JavascriptInterface public void stopSpeaking() {
            runOnUiThread(() -> announcer.stop());
        }

        @JavascriptInterface public void checkUpdate() {
            new Thread(() -> {
                int latest = Updates.latest(), installed = Updates.installed(MainActivity.this);
                // al abrir la app suena en el momento: con la notificación o, si ya salió, solo el tono
                boolean notified = Updates.announce(MainActivity.this, latest);
                if (!notified && latest > installed) Updates.chime(MainActivity.this);
                runOnUiThread(() -> web.evaluateJavascript("window.berexUpdate && berexUpdate(" + latest + "," + installed + ")", null));
            }).start();
        }

        @JavascriptInterface public void downloadUpdate() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(Updates.APK)));
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, "No hay un navegador para descargar.", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface public void floatVideo() {
            runOnUiThread(MainActivity.this::floatWindow);
        }

        @JavascriptInterface public void save(String path) {
            new Thread(() -> copyToDownloads(path)).start(); // sin congelar la pantalla
        }

        private void copyToDownloads(String path) {
            try {
                File file = server.fileFor(URLDecoder.decode(path.split("\\?")[0].replace("+", "%2B"), "UTF-8"));
                if (file == null) { say("El archivo ya no está. Descárgalo otra vez."); return; }
                try (InputStream in = new FileInputStream(file)) { store(file.getName(), in); }
            } catch (Exception e) {
                say("No se pudo guardar el archivo.");
            }
        }

        @JavascriptInterface public void saveBlob(String name, String base64) {
            try {
                store(name.replaceAll("[^\\w. -]", "_"), new ByteArrayInputStream(Base64.decode(base64, Base64.DEFAULT)));
            } catch (Exception e) {
                say("No se pudo guardar el archivo.");
            }
        }

        private void store(String name, InputStream in) throws IOException {
            OutputStream out;
            Uri item = null;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/BerexTube");
                item = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (item == null) throw new IOException("sin destino");
                out = getContentResolver().openOutputStream(item);
            } else {
                File folder = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "BerexTube");
                folder.mkdirs();
                out = new FileOutputStream(new File(folder, name));
            }
            try (OutputStream o = out) {
                byte[] buffer = new byte[64 * 1024];
                for (int n; (n = in.read(buffer)) > 0; ) o.write(buffer, 0, n);
            }
            say("Guardado en Descargas/BerexTube");
        }

        private void say(String text) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show());
        }
    }
}
