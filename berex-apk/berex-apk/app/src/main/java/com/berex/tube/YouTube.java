package com.berex.tube;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Consultas directas a YouTube: mucho más rápidas que arrancar yt-dlp. Si fallan, se usa yt-dlp. */
public class YouTube {
    public interface Http { String post(String url, String body, Map<String, String> headers) throws Exception; }

    /** Devuelve el código HTTP que da la dirección del video. */
    public interface Check { int status(JSONObject source) throws Exception; }

    public static final class Page {
        public final JSONArray items = new JSONArray();
        public String next;
        JSONObject channel;
    }

    private static final String WEB_VERSION = "2.20260708.00.00";
    private static final String VR_VERSION = "1.65.10";
    private static final String PHONE_VERSION = "21.26.364";
    private static final String VR_AGENT = "com.google.android.apps.youtube.vr.oculus/" + VR_VERSION
            + " (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";

    private static final String WEB_API = "https://www.youtube.com/youtubei/v1/";
    private static final String PHONE_API = "https://youtubei.googleapis.com/youtubei/v1/";
    private static final String VISION_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

    private final Http http;
    private volatile String visitor, visionVisitor;

    public YouTube(Http http) { this.http = http != null ? http : YouTube::post; }

    public Page search(String query, String filter, String token) throws Exception {
        JSONObject body = new JSONObject();
        if (token == null) body.put("query", query).put("params", filter);
        else body.put("continuation", token);
        return parse(web("search", body));
    }

    public Page list(String browseId, String token) throws Exception {
        JSONObject body = new JSONObject();
        if (token == null) body.put("browseId", browseId);
        else body.put("continuation", token);
        return parse(web("browse", body));
    }

    public JSONObject channel(String query) throws Exception { return search(query, "EgIQAg==", null).channel; }

    /** Dirección directa del video (MP4 con audio). Si no la consigue, explica por qué. */
    /** Calidad pedida: un solo archivo (respaldo), ahorro de datos o HD. */
    static final int SINGLE = 0, SAVER = 1, HD = 2;

    public JSONObject stream(String id, int quality, Check check) throws Exception {
        StringBuilder why = new StringBuilder();
        for (int attempt = 0; attempt < 2; attempt++) {
            try { // el mismo pedido que hoy usan NewPipe y yt-dlp: no exige verificación
                return works(vision(id, quality), check).put("client", "V");
            } catch (Exception e) {
                String problem = String.valueOf(e.getMessage());
                if (attempt == 0 && problem.contains("403")) { visionVisitor = null; continue; } // otra identificación
                why.append("V: ").append(problem);
                break;
            }
        }
        try {
            JSONObject vr = new JSONObject().put("clientName", "ANDROID_VR").put("clientVersion", VR_VERSION)
                    .put("deviceMake", "Oculus").put("deviceModel", "Quest 3").put("androidSdkVersion", 32)
                    .put("osName", "Android").put("osVersion", "12L").put("hl", "es");
            return works(player(WEB_API, id, vr, VR_AGENT, "28", VR_VERSION, quality), check).put("client", "A").put("skipped", why.toString());
        } catch (Exception e) {
            why.append("; A: ").append(e.getMessage());
        }
        try {
            JSONObject phone = new JSONObject().put("clientName", "ANDROID").put("clientVersion", PHONE_VERSION)
                    .put("androidSdkVersion", 30).put("osName", "Android").put("osVersion", "11").put("hl", "es");
            return works(player(WEB_API, id, phone, "com.google.android.youtube/" + PHONE_VERSION + " (Linux; U; Android 11) gzip",
                    "3", PHONE_VERSION, quality), check).put("client", "B").put("skipped", why.toString());
        } catch (Exception e) {
            why.append("; B: ").append(e.getMessage());
        }
        throw new Exception(why.toString());
    }

    private static JSONObject works(JSONObject source, Check check) throws Exception {
        int status = check.status(source);
        if (status != 200 && status != 206) {
            // la dirección va atada a la IP: saber su tipo ayuda a explicar un rechazo
            String url = source.optString("url");
            String net = !url.contains("ip=") ? "" : url.matches(".*[?&]ip=[^&]*(:|%3[Aa]).*") ? " IPv6" : " IPv4";
            throw new Exception("video rechazado " + status + net);
        }
        if (!source.isNull("audio")) {
            int sound = check.status(new JSONObject().put("url", source.optString("audio")).put("http_headers", source.optJSONObject("http_headers")));
            if (sound != 200 && sound != 206) throw new Exception("audio rechazado " + sound);
        }
        return source;
    }

    private static JSONObject visionClient() throws Exception {
        return new JSONObject().put("clientName", "VISIONOS").put("clientVersion", "1.02")
                .put("deviceMake", "Apple").put("deviceModel", "RealityDevice17,1")
                .put("osName", "visionOS").put("osVersion", "26.5.23O471").put("hl", "es");
    }

    /** visionOS necesita un identificador de visitante propio; se pide una vez y se reutiliza. */
    private JSONObject vision(String id, int quality) throws Exception {
        for (int attempt = 0; ; attempt++) {
            if (visionVisitor == null) {
                JSONObject body = new JSONObject().put("context", new JSONObject().put("client", visionClient()));
                JSONObject context = send("visitor_id", PHONE_API, body, VISION_AGENT, "101", "1.02", null).optJSONObject("responseContext");
                if (context != null && !context.isNull("visitorData")) visionVisitor = context.optString("visitorData");
            }
            try {
                JSONObject client = visionClient();
                if (visionVisitor != null) client.put("visitorData", visionVisitor);
                return player(PHONE_API, id, client, VISION_AGENT, "101", "1.02", quality);
            } catch (Exception e) {
                if (attempt > 0 || !"LOGIN_REQUIRED".equals(e.getMessage())) throw e;
                visionVisitor = null; // caducó: se pide otro
            }
        }
    }

    private JSONObject player(String api, String id, JSONObject client, String agent, String name, String version, int quality) throws Exception {
        JSONObject body = new JSONObject().put("context", new JSONObject().put("client", client))
                .put("videoId", id).put("contentCheckOk", true).put("racyCheckOk", true);
        String own = client.isNull("visitorData") ? (api.equals(PHONE_API) ? null : visitor) : client.optString("visitorData");
        JSONObject data = send("player", api, body, agent, name, version, own);
        JSONObject status = data.optJSONObject("playabilityStatus");
        JSONObject streaming = data.optJSONObject("streamingData");
        String state = status == null ? "sin estado" : status.optString("status");
        if (streaming == null || !"OK".equals(state)) throw new Exception(state);
        JSONArray formats = streaming.optJSONArray("formats");
        JSONObject best = null;
        for (int i = 0; formats != null && i < formats.length(); i++) {
            JSONObject f = formats.optJSONObject(i);
            if (f.isNull("url")) continue;
            String mime = f.optString("mimeType");
            if (f.optInt("itag") == 18) best = f;
            else if (best == null && mime.startsWith("video/mp4") && mime.contains("mp4a")) best = f;
        }
        JSONObject headers = new JSONObject().put("User-Agent", agent);
        JSONObject whole = best == null ? null : new JSONObject().put("url", best.optString("url")).put("http_headers", headers);
        if (whole != null && quality != HD) return whole; // el archivo único es de 360p
        if (quality == SINGLE) throw new Exception("sin archivo único");
        try {
            JSONObject parts = split(streaming.optJSONArray("adaptiveFormats"), headers, quality == HD ? 1080 : 360);
            return whole != null && parts.optInt("size") <= 360 ? whole : parts;
        } catch (Exception e) {
            if (whole != null) return whole;
            throw e;
        }
    }

    /** La mejor imagen H.264 hasta el tamaño pedido y el audio AAC, por separado. */
    private static JSONObject split(JSONArray formats, JSONObject headers, int max) throws Exception {
        JSONObject video = null, audio = null;
        for (int i = 0; formats != null && i < formats.length(); i++) {
            JSONObject f = formats.optJSONObject(i);
            if (f.isNull("url")) continue;
            String mime = f.optString("mimeType");
            if (mime.startsWith("video/mp4") && mime.contains("avc1")) {
                // el lado corto, para que los videos verticales no queden fuera
                int size = Math.min(f.optInt("height"), f.optInt("width") > 0 ? f.optInt("width") : f.optInt("height"));
                if (size <= max && (video == null || size > video.optInt("size"))) video = f.put("size", size);
            } else if (mime.startsWith("audio/mp4")) {
                JSONObject track = f.optJSONObject("audioTrack");
                boolean original = track == null || track.optBoolean("audioIsDefault");
                if (original && (audio == null || f.optInt("itag") == 140)) audio = f;
            }
        }
        if (video == null || audio == null) throw new Exception("sin video directo");
        return new JSONObject().put("url", video.optString("url")).put("audio", audio.optString("url"))
                .put("video_type", video.optString("mimeType")).put("audio_type", audio.optString("mimeType"))
                .put("size", video.optInt("size")).put("http_headers", headers);
    }

    private JSONObject web(String endpoint, JSONObject body) throws Exception {
        JSONObject client = new JSONObject().put("clientName", "WEB").put("clientVersion", WEB_VERSION).put("hl", "es");
        body.put("context", new JSONObject().put("client", client));
        return call(endpoint, body, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
                "1", WEB_VERSION);
    }

    private JSONObject call(String endpoint, JSONObject body, String agent, String name, String version) throws Exception {
        JSONObject data = send(endpoint, WEB_API, body, agent, name, version, visitor);
        JSONObject context = data.optJSONObject("responseContext");
        if (context != null && !context.isNull("visitorData")) visitor = context.optString("visitorData");
        return data;
    }

    private JSONObject send(String endpoint, String api, JSONObject body, String agent, String name, String version, String who) throws Exception {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "application/json");
        headers.put("User-Agent", agent);
        if (api.equals(PHONE_API)) {
            headers.put("X-Goog-Api-Format-Version", "2");
        } else {
            headers.put("Origin", "https://www.youtube.com");
        }
        headers.put("X-Youtube-Client-Name", name);
        headers.put("X-Youtube-Client-Version", version);
        if (who != null) headers.put("X-Goog-Visitor-Id", who);
        return new JSONObject(http.post(api + endpoint + "?prettyPrint=false", body.toString(), headers));
    }

    private static String post(String url, String body, Map<String, String> headers) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(6000);
        c.setReadTimeout(8000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        for (Map.Entry<String, String> h : headers.entrySet()) c.setRequestProperty(h.getKey(), h.getValue());
        try (OutputStream out = c.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
        if (c.getResponseCode() != 200) throw new IOException("YouTube respondió " + c.getResponseCode());
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        try (InputStream in = c.getInputStream()) {
            byte[] buffer = new byte[64 * 1024];
            for (int n; (n = in.read(buffer)) > 0 && result.size() < 8_000_000; ) result.write(buffer, 0, n);
        }
        return result.toString("UTF-8");
    }

    /* ---------- lectura de la respuesta ---------- */
    private static Page parse(JSONObject data) throws Exception {
        Page page = new Page();
        walk(data, page);
        return page;
    }

    private static void walk(Object node, Page page) throws Exception {
        if (node instanceof JSONArray) {
            JSONArray array = (JSONArray) node;
            for (int i = 0; i < array.length(); i++) walk(array.opt(i), page);
        } else if (node instanceof JSONObject) {
            JSONObject object = (JSONObject) node;
            for (java.util.Iterator<String> it = object.keys(); it.hasNext(); ) {
                String key = it.next();
                Object value = object.opt(key);
                JSONObject child = value instanceof JSONObject ? (JSONObject) value : null;
                if (child != null && (key.equals("videoRenderer") || key.equals("gridVideoRenderer") || key.equals("playlistVideoRenderer"))) {
                    video(child, page);
                } else if (child != null && key.equals("playlistRenderer")) {
                    add(page, listItem(child.optString("playlistId"), text(child.opt("title")),
                            text(child.opt("shortBylineText")), find(child, "url", "^(https:)?//.*")));
                } else if (child != null && key.equals("lockupViewModel")) {
                    lockup(child, page);
                } else if (child != null && key.equals("channelRenderer")) {
                    if (page.channel == null) page.channel = channelItem(child);
                } else if (child != null && key.startsWith("continuationItem")) {
                    String token = find(child, "token", ".{10,}");
                    if (!token.isEmpty()) page.next = token;
                } else {
                    walk(value, page);
                }
            }
        }
    }

    private static void add(Page page, JSONObject item) {
        if (item != null) page.items.put(item);
    }

    private static void video(JSONObject v, Page page) throws Exception {
        String channel = text(v.opt("ownerText"));
        if (channel.isEmpty()) channel = text(v.opt("longBylineText"));
        if (channel.isEmpty()) channel = text(v.opt("shortBylineText"));
        double duration = seconds(text(v.opt("lengthText")));
        String views = text(v.opt("viewCountText")).replaceAll("\\D", "");
        add(page, videoItem(v.optString("videoId"), text(v.opt("title")), channel, duration,
                views.isEmpty() || views.length() > 15 ? 0 : Long.parseLong(views)));
    }

    private static void lockup(JSONObject v, Page page) throws Exception {
        JSONObject meta = path(v, "metadata", "lockupMetadataViewModel");
        String id = v.optString("contentId"), type = v.optString("contentType");
        String title = meta == null ? "" : text(meta.opt("title"));
        String channel = "";
        JSONObject rows = path(meta, "metadata", "contentMetadataViewModel");
        if (rows != null) {
            String first = find(rows, "content", ".+");
            if (!first.matches("(?i).*(vista|visualiza|views|hace |video|lista|playlist|mix).*")) channel = first;
        }
        Object image = v.opt("contentImage");
        if (type.endsWith("PLAYLIST")) add(page, listItem(id, title, channel, find(image, "url", "^(https:)?//.*")));
        else if (type.endsWith("VIDEO")) add(page, videoItem(id, title, channel, seconds(find(image, "text", "(\\d+:)?\\d{1,2}:\\d{2}")), 0));
    }

    private static JSONObject videoItem(String id, String title, String channel, double duration, long views) throws Exception {
        if (!id.matches("[\\w-]{11}")) return null;
        return new JSONObject().put("kind", "video").put("id", id).put("title", title.isEmpty() ? "Sin título" : title)
                .put("channel", channel).put("duration", duration).put("views", views)
                .put("url", "https://www.youtube.com/watch?v=" + id).put("thumbnail", "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg");
    }

    private static JSONObject listItem(String id, String title, String channel, String image) throws Exception {
        if (!id.matches("(?!RD)[\\w-]{13,64}")) return null;
        if (image.startsWith("//")) image = "https:" + image;
        return new JSONObject().put("kind", "list").put("id", id).put("title", title.isEmpty() ? "Lista" : title)
                .put("channel", channel).put("thumbnail", image);
    }

    private static final Pattern FOLLOWERS = Pattern.compile("([\\d.,]+)\\s*(mil|[KkMm])?");

    private static JSONObject channelItem(JSONObject c) throws Exception {
        String id = c.optString("channelId");
        if (!id.matches("UC[\\w-]{22}")) return null;
        String label = text(c.opt("videoCountText"));
        if (!label.contains("suscri")) label = text(c.opt("subscriberCountText"));
        long followers = 0;
        Matcher m = FOLLOWERS.matcher(label);
        if (label.contains("suscri") && m.find()) {
            String unit = m.group(2) == null ? "" : m.group(2).toLowerCase(java.util.Locale.ROOT);
            try {
                double number = Double.parseDouble(unit.isEmpty() ? m.group(1).replaceAll("\\D", "") : m.group(1).replace(',', '.'));
                followers = Math.round(number * (unit.equals("m") ? 1_000_000 : unit.isEmpty() ? 1 : 1000));
            } catch (NumberFormatException ignored) { }
        }
        String image = find(c.opt("thumbnail"), "url", "^(https:)?//.*");
        if (image.startsWith("//")) image = "https:" + image;
        return new JSONObject().put("id", id).put("name", text(c.opt("title"))).put("followers", followers).put("thumbnail", image);
    }

    private static double seconds(String clock) {
        if (!clock.matches("(\\d+:)?\\d{1,2}:\\d{2}")) return 0;
        double total = 0;
        for (String part : clock.split(":")) total = total * 60 + Integer.parseInt(part);
        return total;
    }

    private static String text(Object node) {
        if (!(node instanceof JSONObject)) return "";
        JSONObject t = (JSONObject) node;
        if (!t.isNull("simpleText")) return t.optString("simpleText");
        if (!t.isNull("content")) return t.optString("content");
        StringBuilder all = new StringBuilder();
        JSONArray runs = t.optJSONArray("runs");
        for (int i = 0; runs != null && i < runs.length(); i++) all.append(runs.optJSONObject(i).optString("text"));
        return all.toString();
    }

    private static JSONObject path(JSONObject node, String... keys) {
        for (String key : keys) node = node == null ? null : node.optJSONObject(key);
        return node;
    }

    /** Primer texto con esa clave que cumpla el patrón, a cualquier profundidad. */
    private static String find(Object node, String key, String pattern) {
        if (node instanceof JSONArray) {
            JSONArray array = (JSONArray) node;
            for (int i = 0; i < array.length(); i++) {
                String found = find(array.opt(i), key, pattern);
                if (!found.isEmpty()) return found;
            }
        } else if (node instanceof JSONObject) {
            JSONObject object = (JSONObject) node;
            Object own = object.opt(key);
            if (own instanceof String && ((String) own).matches(pattern)) return (String) own;
            for (java.util.Iterator<String> it = object.keys(); it.hasNext(); ) {
                String found = find(object.opt(it.next()), key, pattern);
                if (!found.isEmpty()) return found;
            }
        }
        return "";
    }
}
