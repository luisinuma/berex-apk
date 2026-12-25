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

    private final Http http;
    private volatile String visitor;

    public YouTube(Http http) { this.http = http != null ? http : YouTube::send; }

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

    /** Dirección directa del video (MP4 360p con audio). Si no la consigue, explica por qué. */
    public JSONObject stream(String id) throws Exception {
        String reason = "";
        try {
            JSONObject vr = new JSONObject().put("clientName", "ANDROID_VR").put("clientVersion", VR_VERSION)
                    .put("deviceMake", "Oculus").put("deviceModel", "Quest 3").put("androidSdkVersion", 32)
                    .put("osName", "Android").put("osVersion", "12L").put("hl", "es");
            return player(id, vr, VR_AGENT, "28", VR_VERSION);
        } catch (Exception e) {
            reason = "A: " + e.getMessage();
        }
        try {
            JSONObject phone = new JSONObject().put("clientName", "ANDROID").put("clientVersion", PHONE_VERSION)
                    .put("androidSdkVersion", 30).put("osName", "Android").put("osVersion", "11").put("hl", "es");
            return player(id, phone, "com.google.android.youtube/" + PHONE_VERSION + " (Linux; U; Android 11) gzip", "3", PHONE_VERSION);
        } catch (Exception e) {
            throw new Exception(reason + " · B: " + e.getMessage());
        }
    }

    private JSONObject player(String id, JSONObject client, String agent, String name, String version) throws Exception {
        JSONObject body = new JSONObject().put("context", new JSONObject().put("client", client))
                .put("videoId", id).put("contentCheckOk", true).put("racyCheckOk", true);
        JSONObject data = call("player", body, agent, name, version);
        JSONObject status = data.optJSONObject("playabilityStatus");
        JSONObject streaming = data.optJSONObject("streamingData");
        String state = status == null ? "sin estado" : status.optString("status");
        if (streaming == null || !"OK".equals(state)) throw new Exception(state);
        JSONArray formats = streaming.optJSONArray("formats");
        for (int i = 0; formats != null && i < formats.length(); i++) {
            JSONObject f = formats.optJSONObject(i);
            if (f.optInt("itag") == 18 && !f.isNull("url")) {
                return new JSONObject().put("url", f.optString("url"))
                        .put("http_headers", new JSONObject().put("User-Agent", agent));
            }
        }
        throw new Exception("sin formato 18");
    }

    private JSONObject web(String endpoint, JSONObject body) throws Exception {
        JSONObject client = new JSONObject().put("clientName", "WEB").put("clientVersion", WEB_VERSION).put("hl", "es");
        body.put("context", new JSONObject().put("client", client));
        return call(endpoint, body, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
                "1", WEB_VERSION);
    }

    private JSONObject call(String endpoint, JSONObject body, String agent, String name, String version) throws Exception {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "application/json");
        headers.put("User-Agent", agent);
        headers.put("Origin", "https://www.youtube.com");
        headers.put("X-Youtube-Client-Name", name);
        headers.put("X-Youtube-Client-Version", version);
        if (visitor != null) headers.put("X-Goog-Visitor-Id", visitor);
        JSONObject data = new JSONObject(http.post("https://www.youtube.com/youtubei/v1/" + endpoint + "?prettyPrint=false", body.toString(), headers));
        JSONObject context = data.optJSONObject("responseContext");
        if (context != null && !context.isNull("visitorData")) visitor = context.optString("visitorData");
        return data;
    }

    private static String send(String url, String body, Map<String, String> headers) throws IOException {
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
