package com.berex.tube;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** El mismo servidor de BEREX TUBE (server.js), pero dentro del celular y solo para esta app. */
public final class LocalServer {
    public interface Web { InputStream open(String path) throws IOException; }

    private static final int PAGE = 20;
    private static final long FILE_TTL = 6L * 60 * 60 * 1000;
    private static final String[] HOSTS = {"youtube.com", "youtu.be", "facebook.com", "fb.watch", "instagram.com", "tiktok.com", "pinterest.com", "pin.it", "soundcloud.com"};

    private final Engine engine;
    private final Web web;
    private final File dir;
    private final String token;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Semaphore downloads = new Semaphore(2, true);
    private final Semaphore logos = new Semaphore(6, true);
    private final Map<String, byte[]> images = new ConcurrentHashMap<>();
    private final Map<String, Cached> pages = new ConcurrentHashMap<>();
    private final Map<String, Stream> streams = new ConcurrentHashMap<>();
    private final Map<String, String> tokens = new ConcurrentHashMap<>();
    private final Map<String, String> slow = new ConcurrentHashMap<>(); // id → por qué no sirvió la vía rápida
    private volatile int fastFailures;
    private volatile long fastPaused;
    private final Map<String, String> how = new ConcurrentHashMap<>();
    private ServerSocket socket;
    public YouTube youtube = new YouTube(null);

    private interface Fast { YouTube.Page get(String token) throws Exception; }

    public LocalServer(Engine engine, Web web, File dir, String token) {
        this.engine = engine;
        this.web = web;
        this.dir = dir;
        this.token = token;
    }

    /** Puerto fijo para que la música guardada y los favoritos no se pierdan. */
    public int start(int preferred) throws IOException {
        InetAddress local = InetAddress.getByName("127.0.0.1");
        for (int port = preferred; socket == null; port++) {
            ServerSocket candidate = new ServerSocket();
            candidate.setReuseAddress(true); // para reabrir en el mismo puerto
            try {
                candidate.bind(new InetSocketAddress(local, port), 50);
                socket = candidate;
            } catch (BindException e) {
                candidate.close();
                if (port > preferred + 20) throw e;
            }
        }
        dir.mkdirs();
        clean();
        pool.execute(() -> {
            while (!socket.isClosed()) {
                try {
                    Socket client = socket.accept();
                    pool.execute(() -> handle(client));
                } catch (IOException ignored) { /* se cerró */ }
            }
        });
        return socket.getLocalPort();
    }

    public void stop() {
        try { socket.close(); } catch (IOException ignored) { }
        pool.shutdownNow();
    }

    /* ---------- HTTP ---------- */
    private static final class Request {
        String method, path;
        final Map<String, String> query = new HashMap<>();
        final Map<String, String> headers = new HashMap<>();
        InputStream body;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0 && c != '\n') {
            if (c != '\r') line.write(c);
            if (line.size() > 16_000) throw new IOException("encabezado demasiado largo");
        }
        return line.toString("UTF-8");
    }

    private void handle(Socket client) {
        try (Socket s = client) {
            s.setSoTimeout(60_000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = new BufferedOutputStream(s.getOutputStream());
            String[] first = readLine(in).split(" ");
            if (first.length < 2) return;
            Request r = new Request();
            r.method = first[0];
            String target = first[1];
            int mark = target.indexOf('?');
            r.path = URLDecoder.decode((mark < 0 ? target : target.substring(0, mark)).replace("+", "%2B"), "UTF-8");
            if (mark >= 0) {
                for (String pair : target.substring(mark + 1).split("&")) {
                    int eq = pair.indexOf('=');
                    if (eq > 0) r.query.put(URLDecoder.decode(pair.substring(0, eq), "UTF-8"), URLDecoder.decode(pair.substring(eq + 1), "UTF-8"));
                }
            }
            for (String line = readLine(in); !line.isEmpty(); line = readLine(in)) {
                int colon = line.indexOf(':');
                if (colon > 0) r.headers.put(line.substring(0, colon).toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
            }
            r.body = in;
            route(r, out, s);
            out.flush();
        } catch (Exception ignored) { /* el navegador cerró la conexión */ }
    }

    private void route(Request r, OutputStream out, Socket s) throws Exception {
        // Solo esta app: se comprueban la dirección y una clave que únicamente tiene su pantalla.
        String host = r.headers.getOrDefault("host", "");
        if (!host.startsWith("127.0.0.1:")) { text(out, 403, "Origen no permitido."); return; }
        boolean secret = r.path.startsWith("/api/") || r.path.startsWith("/files/");
        if (secret && !r.headers.getOrDefault("cookie", "").contains("bk=" + token)) { text(out, 403, "Origen no permitido."); return; }
        try {
            switch (r.path) {
                case "/api/health": health(out); break;
                case "/api/info": info(r, out); break;
                case "/api/search": search(r, out); break;
                case "/api/channel": channel(r, out); break;
                case "/api/browse": browse(r, out); break;
                case "/api/suggest": suggest(r, out); break;
                case "/api/prepare": prepare(r, out); break;
                case "/api/stream": stream(r, out); break;
                case "/api/tracks": tracks(r, out); break;
                case "/api/findstream": json(out, 200, new JSONObject().put("url", RadioFinder.find(r.query.getOrDefault("url", "")))); break;
                case "/api/radio": radio(r, out); break;
                case "/api/radiocheck": radioCheck(r, out); break;
                case "/api/logo": logo(r, out); break;
                case "/api/how": json(out, 200, new JSONObject().put("how", how.getOrDefault(r.query.getOrDefault("id", ""), ""))); break;
                case "/api/download": download(r, out, s); break;
                case "/api/mix": mix(r, out); break;
                case "/api/compress": compress(r, out); break;
                default:
                    if (r.path.startsWith("/files/")) file(r, out);
                    else page(r, out);
            }
        } catch (Exception e) {
            json(out, 500, new JSONObject().put("error", friendly(e.getMessage())));
        }
    }

    private static void head(OutputStream out, int status, String type, long length, String... extra) throws IOException {
        StringBuilder h = new StringBuilder("HTTP/1.1 ").append(status).append(status < 300 ? " OK" : " Error")
                .append("\r\nConnection: close\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\n");
        if (type != null) h.append("Content-Type: ").append(type).append("\r\n");
        if (length >= 0) h.append("Content-Length: ").append(length).append("\r\n");
        for (String line : extra) h.append(line).append("\r\n");
        out.write(h.append("\r\n").toString().getBytes(StandardCharsets.UTF_8));
    }

    private static void text(OutputStream out, int status, String body) throws IOException {
        byte[] data = body.getBytes(StandardCharsets.UTF_8);
        head(out, status, "text/plain; charset=utf-8", data.length);
        out.write(data);
    }

    private static void json(OutputStream out, int status, JSONObject body) throws IOException {
        byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
        head(out, status, "application/json; charset=utf-8", data.length);
        out.write(data);
    }

    private static void copy(InputStream in, OutputStream out, long limit) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        while (limit > 0) {
            int n = in.read(buffer, 0, (int) Math.min(buffer.length, limit));
            if (n < 0) break;
            out.write(buffer, 0, n);
            limit -= n;
        }
    }

    private static String mime(String name) {
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (ext) {
            case "html": return "text/html; charset=utf-8";
            case "js": return "text/javascript; charset=utf-8";
            case "css": return "text/css; charset=utf-8";
            case "webmanifest": return "application/manifest+json";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "jpg": return "image/jpeg";
            case "mp4": return "video/mp4";
            case "mp3": return "audio/mpeg";
            case "srt": return "text/plain; charset=utf-8";
            default: return "application/octet-stream";
        }
    }

    private void page(Request r, OutputStream out) throws IOException {
        String path = r.path.equals("/") ? "/index.html" : r.path;
        if (path.contains("..")) { text(out, 400, "Nombre no válido"); return; }
        try (InputStream in = web.open(path.substring(1))) {
            head(out, 200, mime(path), -1);
            copy(in, out, Long.MAX_VALUE);
        } catch (FileNotFoundException e) {
            text(out, 404, "No existe");
        }
    }

    /* ---------- consultas ---------- */
    private static String str(JSONObject o, String key) { return o == null || o.isNull(key) ? "" : o.optString(key); }

    private static String friendly(String error) {
        String line = "";
        for (String l : String.valueOf(error).split("\n")) if (l.startsWith("ERROR")) line = l;
        String low = line.toLowerCase(Locale.ROOT);
        if (low.matches(".*(private|log ?in|cookies|sign in).*")) return "El contenido es privado o YouTube pide iniciar sesión.";
        if (low.contains("unsupported url")) return "Enlace no compatible.";
        if (low.matches(".*(not available|removed|404).*")) return "El contenido no está disponible.";
        line = line.replaceFirst("^ERROR:\\s*", "");
        return line.isEmpty() ? "No se pudo procesar el enlace." : line.substring(0, Math.min(200, line.length()));
    }

    private JSONObject query(String url, String... options) throws Exception {
        List<String> args = new ArrayList<>(Arrays.asList("--dump-single-json", "--no-playlist", "--no-warnings"));
        args.addAll(Arrays.asList(options));
        return new JSONObject(engine.run(UUID.randomUUID().toString(), url, args, null));
    }

    private static String validUrl(String raw) {
        try {
            URI u = new URI(String.valueOf(raw).trim());
            String host = u.getHost().toLowerCase(Locale.ROOT);
            if (!u.getScheme().matches("(?i)https?") || u.getUserInfo() != null || u.getPort() >= 0) return null;
            for (String h : HOSTS) if (host.equals(h) || host.endsWith("." + h)) return u.toString();
        } catch (Exception ignored) { }
        return null;
    }

    private void health(OutputStream out) throws Exception {
        boolean ready = engine.ready();
        json(out, 200, new JSONObject().put("ok", true).put("ytdlp", ready).put("ffmpeg", ready).put("lanUrl", JSONObject.NULL));
    }

    private void info(Request r, OutputStream out) throws Exception {
        int length = Integer.parseInt(r.headers.getOrDefault("content-length", "0"));
        if (length <= 0 || length > 10_000) { json(out, 400, new JSONObject().put("error", "Enlace no válido.")); return; }
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        copy(r.body, body, length);
        String url = validUrl(str(new JSONObject(body.toString("UTF-8")), "url"));
        if (url == null) { json(out, 400, new JSONObject().put("error", "Enlace no válido o plataforma no admitida.")); return; }
        JSONObject j = query(url, "--skip-download");
        int max = 0;
        JSONArray formats = j.optJSONArray("formats");
        for (int i = 0; formats != null && i < formats.length(); i++) {
            JSONObject f = formats.optJSONObject(i);
            int h = f.optInt("height"), w = f.optInt("width");
            if (!"none".equals(str(f, "vcodec")) && h > 0) max = Math.max(max, w > 0 ? Math.min(h, w) : h);
        }
        JSONArray subtitles = new JSONArray();
        JSONObject subs = j.optJSONObject("subtitles");
        if (subs != null) for (Iterator<String> it = subs.keys(); it.hasNext(); ) subtitles.put(it.next());
        JSONObject auto = j.optJSONObject("automatic_captions");
        String uploader = str(j, "uploader").isEmpty() ? str(j, "channel") : str(j, "uploader");
        json(out, 200, new JSONObject().put("id", str(j, "id"))
                .put("title", str(j, "title").isEmpty() ? "Sin título" : str(j, "title"))
                .put("uploader", uploader).put("duration", j.optDouble("duration", 0)).put("thumbnail", str(j, "thumbnail"))
                .put("maxHeight", max > 0 ? (Object) max : JSONObject.NULL)
                .put("subtitles", subtitles).put("autoSubtitles", auto != null && auto.keys().hasNext()));
    }

    private static String searchUrl(String q, String filter) throws Exception {
        return "https://www.youtube.com/results?search_query=" + URLEncoder.encode(q, "UTF-8") + "&sp=" + filter;
    }

    private static String thumbOf(JSONObject e) {
        JSONArray list = e.optJSONArray("thumbnails");
        String url = list == null || list.length() == 0 ? "" : str(list.optJSONObject(list.length() - 1), "url");
        if (url.startsWith("//")) url = "https:" + url;
        return url.startsWith("https://") ? url : "";
    }

    private static final Pattern LIST_ID = Pattern.compile("[?&]list=((?!RD)[\\w-]{13,64})");

    private static JSONObject item(JSONObject e) throws Exception {
        String id = str(e, "id"), channel = str(e, "channel").isEmpty() ? str(e, "uploader") : str(e, "channel");
        String title = str(e, "title");
        if (id.matches("[\\w-]{11}") && !"YoutubeTab".equals(str(e, "ie_key"))) {
            return new JSONObject().put("kind", "video").put("id", id).put("title", title.isEmpty() ? "Sin título" : title)
                    .put("channel", channel).put("duration", e.optDouble("duration", 0)).put("views", e.optLong("view_count", 0))
                    .put("url", "https://www.youtube.com/watch?v=" + id).put("thumbnail", "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg");
        }
        Matcher m = LIST_ID.matcher(str(e, "url"));
        if (!m.find()) return null;
        return new JSONObject().put("kind", "list").put("id", m.group(1)).put("title", title.isEmpty() ? "Lista" : title)
                .put("channel", channel).put("thumbnail", thumbOf(e));
    }

    private static final class Cached {
        final String body;
        final long expires = System.currentTimeMillis() + 10 * 60_000;
        Cached(String body) { this.body = body; }
    }

    private static JSONArray only(JSONArray items, String kind) {
        JSONArray result = new JSONArray();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (kind == null || kind.equals(item.optString("kind"))) result.put(item);
        }
        return result;
    }

    private void listing(Request r, OutputStream out, String url, String kind, Fast fast) throws Exception {
        int page = 1;
        try { page = Math.min(50, Math.max(1, Integer.parseInt(r.query.getOrDefault("page", "1")))); } catch (NumberFormatException ignored) { }
        String key = page + " " + url;
        Cached cached = pages.get(key);
        if (cached == null || cached.expires < System.currentTimeMillis()) {
            JSONObject body = null;
            String token = page > 1 ? tokens.get(key) : null;
            if (page == 1 || token != null) {
                try { // camino rápido
                    YouTube.Page found = fast.get(token);
                    JSONArray items = only(found.items, kind);
                    if (items.length() > 0) {
                        body = new JSONObject().put("items", items).put("more", found.next != null);
                        if (found.next != null) tokens.put((page + 1) + " " + url, found.next);
                    }
                } catch (Exception ignored) { /* se intenta con yt-dlp */ }
            }
            if (body == null) {
            int first = (page - 1) * PAGE + 1;
            JSONObject data = query(url, "--flat-playlist", "--yes-playlist", "-I", first + ":" + (first + PAGE - 1));
            JSONArray entries = data.optJSONArray("entries"), items = new JSONArray();
            for (int i = 0; entries != null && i < entries.length(); i++) {
                JSONObject found = item(entries.optJSONObject(i));
                if (found != null) items.put(found);
            }
            body = new JSONObject().put("items", items).put("more", entries != null && entries.length() >= PAGE);
            }
            cached = new Cached(body.toString());
            if (pages.size() > 100) pages.clear();
            if (body.optJSONArray("items").length() > 0) pages.put(key, cached);
        }
        byte[] data = cached.body.getBytes(StandardCharsets.UTF_8);
        head(out, 200, "application/json; charset=utf-8", data.length);
        out.write(data);
    }

    private static String words(Request r) {
        String q = r.query.getOrDefault("q", "").trim();
        return q.isEmpty() || q.length() > 100 ? null : q;
    }

    private void search(Request r, OutputStream out) throws Exception {
        String q = words(r);
        if (q == null) { json(out, 400, new JSONObject().put("error", "Escribe qué quieres buscar.")); return; }
        if ("soundcloud".equals(r.query.get("source"))) { soundcloud(q, out); return; }
        boolean lists = "lists".equals(r.query.get("kind"));
        listing(r, out, searchUrl(q, lists ? "EgIQAw%3D%3D" : "EgIQAQ%3D%3D"), lists ? "list" : "video",
                token -> youtube.search(q, lists ? "EgIQAw==" : "EgIQAQ==", token));
    }

    // Canciones de SoundCloud (para el Auto DJ).
    private void soundcloud(String q, OutputStream out) throws Exception {
        JSONArray entries = query("scsearch20:" + q, "--flat-playlist", "--yes-playlist").optJSONArray("entries");
        JSONArray items = new JSONArray();
        for (int i = 0; entries != null && i < entries.length(); i++) {
            JSONObject e = entries.optJSONObject(i);
            if (e == null) continue;
            String url = str(e, "webpage_url").startsWith("https://soundcloud.com/") ? str(e, "webpage_url") : str(e, "url");
            if (validUrl(url) == null) continue;
            items.put(new JSONObject().put("url", url)
                    .put("title", str(e, "title").isEmpty() ? "Canción de SoundCloud" : str(e, "title"))
                    .put("uploader", str(e, "uploader")).put("duration", e.optDouble("duration", 0)).put("thumbnail", thumbOf(e)));
        }
        json(out, 200, new JSONObject().put("items", items));
    }

    private void channel(Request r, OutputStream out) throws Exception {
        String q = words(r);
        JSONObject found = null;
        boolean answered = false;
        if (q != null) {
            try { found = youtube.channel(q); answered = found != null; } catch (Exception ignored) { }
        }
        if (q != null && !answered) {
            JSONArray entries = query(searchUrl(q, "EgIQAg%3D%3D"), "--flat-playlist", "--yes-playlist", "-I", "1").optJSONArray("entries");
            JSONObject e = entries == null ? null : entries.optJSONObject(0);
            if (e != null) {
                String id = str(e, "channel_id").isEmpty() ? str(e, "id") : str(e, "channel_id");
                if (id.matches("UC[\\w-]{22}")) {
                    found = new JSONObject().put("id", id).put("name", str(e, "channel").isEmpty() ? str(e, "title") : str(e, "channel"))
                            .put("followers", e.optLong("channel_follower_count", 0)).put("thumbnail", thumbOf(e));
                }
            }
        }
        json(out, 200, new JSONObject().put("channel", found == null ? JSONObject.NULL : found));
    }

    private void browse(Request r, OutputStream out) throws Exception {
        String id = r.query.getOrDefault("id", "");
        if (id.matches("UC[\\w-]{22}")) listing(r, out, "https://www.youtube.com/channel/" + id + "/videos", "video",
                token -> youtube.list("VLUU" + id.substring(2), token));
        else if (id.matches("(?!RD)[\\w-]{13,64}")) listing(r, out, "https://www.youtube.com/playlist?list=" + id, "video",
                token -> youtube.list("VL" + id, token));
        else json(out, 400, new JSONObject().put("error", "Canal o lista no válidos."));
    }

    private void suggest(Request r, OutputStream out) throws Exception {
        JSONArray list = new JSONArray();
        String q = words(r);
        if (q != null) {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL("https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=es&ie=utf-8&oe=utf-8&q=" + URLEncoder.encode(q, "UTF-8")).openConnection();
                c.setConnectTimeout(5000);
                c.setReadTimeout(5000);
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                try (InputStream in = c.getInputStream()) { copy(in, body, 100_000); }
                JSONArray words = new JSONArray(body.toString("UTF-8")).optJSONArray(1);
                for (int i = 0; words != null && i < Math.min(10, words.length()); i++) list.put(words.optString(i));
            } catch (Exception ignored) { /* sin sugerencias */ }
        }
        json(out, 200, new JSONObject().put("suggestions", list));
    }

    /* ---------- ver sin anuncios ---------- */
    private static final class Stream {
        FutureTask<JSONObject> task;
        final long expires = System.currentTimeMillis() + 30 * 60_000;
    }

    /** Cada video se guarda aparte según la calidad pedida. */
    private static String streamKey(String id, int quality) { return quality == YouTube.HD ? id : id + "~" + quality; }

    private static int quality(Request r) {
        return "1".equals(r.query.get("plain")) ? YouTube.SINGLE : "1".equals(r.query.get("low")) ? YouTube.SAVER : YouTube.HD;
    }

    private JSONObject resolve(String id, int quality) throws Exception {
        String wanted = streamKey(id, quality);
        Stream stream = streams.compute(wanted, (key, old) -> {
            if (old != null && old.expires > System.currentTimeMillis()) return old;
            Stream fresh = new Stream();
            fresh.task = new FutureTask<>(() -> find(id, quality));
            return fresh;
        });
        stream.task.run(); // solo el primero ejecuta; los demás esperan el resultado
        try {
            JSONObject info = stream.task.get();
            if (str(info, "url").isEmpty()) throw new IOException("sin formato");
            return info;
        } catch (Exception e) {
            streams.remove(wanted);
            throw e;
        }
    }

    private static HttpURLConnection open(JSONObject source, String range) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(str(source, "url")).openConnection();
        c.setConnectTimeout(15_000);
        c.setReadTimeout(30_000);
        JSONObject headers = source.optJSONObject("http_headers");
        if (headers != null) for (Iterator<String> it = headers.keys(); it.hasNext(); ) { String name = it.next(); c.setRequestProperty(name, str(headers, name)); }
        if (range != null) c.setRequestProperty("Range", range);
        return c;
    }

    private JSONObject find(String id, int quality) throws Exception {
        long start = System.currentTimeMillis();
        String[] why = {""};
        JSONObject quick = quickStream(id, why, quality);
        // si el HD no responde, el archivo único de 360p sigue siendo mucho más rápido que yt-dlp
        if (quick == null && quality == YouTube.HD) quick = quickStream(id, why, YouTube.SINGLE);
        if (quick != null) {
            String skipped = str(quick, "skipped");
            how.put(id, "vía rápida " + str(quick, "client") + ", " + seconds(start) + (skipped.isEmpty() ? "" : " (" + skipped + ")"));
            return quick;
        }
        String url = "https://www.youtube.com/watch?v=" + id, format = "18/b[ext=mp4][vcodec^=avc1][acodec^=mp4a]";
        how.put(id, "vía lenta (" + why[0] + ")"); // se ve en pantalla mientras carga
        JSONObject slowResult = query(url, "-f", format);
        how.put(id, "vía lenta, " + seconds(start) + " (" + why[0] + ")");
        return slowResult;
    }

    private static String seconds(long start) { return (System.currentTimeMillis() - start + 500) / 1000 + " s"; }

    /** Dirección en un segundo; solo vale si de verdad entrega el video. */
    private JSONObject quickStream(String id, String[] why, int quality) {
        if (slow.containsKey(id)) { why[0] = slow.get(id); return null; }
        if (fastFailures >= 4 && System.currentTimeMillis() < fastPaused) { why[0] = "vía rápida en pausa"; return null; }
        try {
            JSONObject source = youtube.stream(id, quality, candidate -> {
                int status = probe(candidate, "bytes=0-65535");
                if (status != 200 && status != 206) return status;
                // también más adelante: hay direcciones que solo entregan el comienzo (416 = el archivo es más corto)
                int later = probe(candidate, "bytes=4194304-4259839");
                return later == 416 ? status : later;
            });
            fastFailures = 0;
            return source;
        } catch (Exception e) {
            why[0] = String.valueOf(e.getMessage());
        }
        fastFailures++;
        fastPaused = System.currentTimeMillis() + 5 * 60_000;
        return null;
    }

    private static int probe(JSONObject source, String range) throws IOException {
        HttpURLConnection c = open(source, range);
        int status = c.getResponseCode();
        c.disconnect();
        return status;
    }

    private void prepare(Request r, OutputStream out) throws Exception {
        String id = r.query.getOrDefault("id", "");
        boolean full = "1".equals(r.query.get("full")); // la siguiente canción: se deja lista del todo
        int quality = quality(r);
        if (id.matches("[\\w-]{11}") && full) {
            pool.submit(() -> { resolve(id, quality); return null; });
        } else if (id.matches("[\\w-]{11}") && !streams.containsKey(streamKey(id, quality))) {
            Callable<Void> work = () -> {
                long start = System.currentTimeMillis();
                JSONObject quick = quickStream(id, new String[]{""}, quality);
                if (quick != null) {
                    Stream ready = new Stream();
                    ready.task = new FutureTask<>(() -> quick);
                    streams.putIfAbsent(streamKey(id, quality), ready);
                    how.put(id, "vía rápida " + str(quick, "client") + ", " + seconds(start));
                }
                return null;
            };
            Future<Void> done = pool.submit(work);
            if ("1".equals(r.query.get("wait"))) try { done.get(); } catch (Exception ignored) { }
        }
        head(out, 204, null, 0);
    }

    /** Dice a la pantalla si el video viene en un archivo o en dos pistas. */
    private void tracks(Request r, OutputStream out) throws Exception {
        String id = r.query.getOrDefault("id", "");
        JSONObject answer = new JSONObject().put("split", false);
        if (id.matches("[\\w-]{11}")) try {
            JSONObject source = resolve(id, quality(r));
            if (!source.isNull("audio")) answer.put("split", true)
                    .put("videoType", str(source, "video_type")).put("audioType", str(source, "audio_type"));
        } catch (Exception ignored) { /* /api/stream dará el error */ }
        json(out, 200, answer);
    }

    /* ---------- radios ---------- */
    private void radio(Request r, OutputStream out) throws Exception {
        HttpURLConnection c = StationNet.audio(r.query.getOrDefault("url", ""));
        if (c == null) { text(out, 502, ""); return; }
        try {
            if (StationNet.isHls(c)) { // lista de tramos: la abre el propio reproductor
                head(out, 302, null, 0, "Location: " + c.getURL());
                return;
            }
            String type = c.getContentType();
            head(out, 200, type == null || type.startsWith("application/octet") ? "audio/mpeg" : type, -1);
            try (InputStream in = c.getInputStream()) { // en vivo: se entrega según llega
                byte[] buffer = new byte[8 * 1024];
                for (int n; (n = in.read(buffer)) >= 0; ) {
                    out.write(buffer, 0, n);
                    out.flush();
                }
            }
        } finally {
            c.disconnect();
        }
    }

    private void radioCheck(Request r, OutputStream out) throws Exception {
        HttpURLConnection c = StationNet.audio(r.query.getOrDefault("url", ""));
        if (c != null) c.disconnect();
        json(out, 200, new JSONObject().put("ok", c != null));
    }

    private void logo(Request r, OutputStream out) throws Exception {
        String icon = r.query.getOrDefault("u", ""), page = r.query.getOrDefault("page", ""), key = icon + "|" + page;
        byte[] data = images.get(key);
        if (data == null) {
            logos.acquire();
            try { data = StationNet.logo(icon, page); } finally { logos.release(); }
            if (data == null) data = new byte[0];
            if (images.size() > 300) images.clear();
            images.put(key, data);
        }
        String type = StationNet.imageType(data);
        if (type == null) { text(out, 404, ""); return; }
        head(out, 200, type, data.length);
        out.write(data);
    }

    private static final long CHUNK = 1024 * 1024; // pedidos pequeños, como los del propio YouTube
    private static final Pattern TOTAL = Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)");

    private void stream(Request r, OutputStream out) throws Exception {
        String id = r.query.getOrDefault("id", "");
        if (!id.matches("[\\w-]{11}")) { text(out, 400, ""); return; }
        Matcher wanted = RANGE.matcher(r.headers.getOrDefault("range", ""));
        boolean partial = wanted.matches() && !wanted.group(1).isEmpty();
        long from = partial ? Long.parseLong(wanted.group(1)) : 0;
        long limit = partial && !wanted.group(2).isEmpty() ? Long.parseLong(wanted.group(2)) : Long.MAX_VALUE;

        String track = r.query.getOrDefault("track", "");
        int quality = quality(r);

        JSONObject source = null;
        HttpURLConnection c = null;
        int status = 0;
        for (int attempt = 0; attempt < 2; attempt++) {
            source = resolve(id, quality);
            if (!source.isNull("audio") && !"v".equals(track)) source = new JSONObject().put("url", str(source, "audio"))
                    .put("client", str(source, "client")).put("http_headers", source.optJSONObject("http_headers"));
            c = open(source, "bytes=" + from + "-" + Math.min(limit, from + CHUNK - 1));
            status = c.getResponseCode();
            if (status == 200 || status == 206) break;
            streams.remove(streamKey(id, quality)); // la dirección no sirve: se pide otra con yt-dlp
            slow.put(id, "rápida " + str(source, "client") + " dio " + status);
        }
        if (status != 200 && status != 206) { text(out, 502, ""); return; }
        Matcher got = TOTAL.matcher(String.valueOf(c.getHeaderField("Content-Range")));
        if (status == 200 || !got.matches()) { // no admite tramos: se entrega tal cual
            head(out, status, c.getContentType(), c.getContentLengthLong());
            try (InputStream in = c.getInputStream()) { copy(in, out, Long.MAX_VALUE); }
            return;
        }
        long total = Long.parseLong(got.group(3)), to = Math.min(limit, total - 1);
        List<String> extra = new ArrayList<>();
        extra.add("Accept-Ranges: bytes");
        if (partial) extra.add("Content-Range: bytes " + from + "-" + to + "/" + total);
        head(out, partial ? 206 : 200, c.getContentType(), to - from + 1, extra.toArray(new String[0]));
        long next = from;
        while (next <= to) {
            long end = Math.min(to, next + CHUNK - 1);
            if (next != from) {
                c = open(source, "bytes=" + next + "-" + end);
                if (c.getResponseCode() != 206) return;
            }
            try (InputStream in = c.getInputStream()) { copy(in, out, end - next + 1); }
            out.flush();
            next = end + 1;
        }
    }

    /* ---------- descargas ---------- */
    private static Double time(String value) {
        if (value == null || value.isEmpty()) return null;
        if (!value.trim().matches("(\\d{1,3}:)?([0-5]?\\d:)?\\d{1,6}(\\.\\d+)?")) return Double.NaN;
        double total = 0;
        for (String part : value.trim().split(":")) total = total * 60 + Double.parseDouble(part);
        return total;
    }

    private static void event(OutputStream out, String name, JSONObject data) {
        synchronized (out) {
            try {
                out.write(("event: " + name + "\ndata: " + data + "\n\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
            } catch (IOException ignored) { /* el usuario canceló */ }
        }
    }

    private static void stage(OutputStream out, String name, String text, Object percent) {
        try { event(out, name, new JSONObject().put("stage", text).put("percent", percent)); } catch (Exception ignored) { }
    }

    private static void fail(OutputStream out, String message) throws Exception {
        event(out, "fail", new JSONObject().put("message", message));
    }

    private void download(Request r, OutputStream out, Socket socket) throws Exception {
        String type = r.query.getOrDefault("type", ""), quality = r.query.getOrDefault("quality", "");
        String lang = r.query.getOrDefault("lang", "es"), url = validUrl(r.query.get("url"));
        Double start = time(r.query.get("start")), end = time(r.query.get("end"));
        head(out, 200, "text/event-stream", -1);
        out.flush();
        if (url == null) { fail(out, "Enlace no válido o plataforma no admitida."); return; }
        if (!type.matches("mp3|mp4|srt")) { fail(out, "Formato no válido."); return; }
        if (type.equals("mp4") && !quality.matches("360|480|720|1080|1440|2160")) { fail(out, "Calidad no válida."); return; }
        if (type.equals("mp3") && !quality.matches("128|192|320")) { fail(out, "Bitrate no válido."); return; }
        if (type.equals("srt") && !lang.matches("es|en|pt")) { fail(out, "Idioma no válido."); return; }
        if ((start != null && start.isNaN()) || (end != null && end.isNaN())) { fail(out, "Tiempo no válido. Usa mm:ss."); return; }
        if (start != null && end != null && end <= start) { fail(out, "El fin debe ser mayor que el inicio."); return; }

        String job = UUID.randomUUID().toString();
        File jobDir = new File(dir, job);
        boolean[] cancelled = {false};
        // Si la app cierra la conexión (Cancelar), se detiene yt-dlp.
        socket.setSoTimeout(0);
        pool.execute(() -> {
            try { while (r.body.read() >= 0) { /* nada más que leer */ } } catch (IOException ignored) { }
            synchronized (cancelled) {
                if (!cancelled[0]) { cancelled[0] = true; engine.cancel(job); }
            }
        });

        stage(out, "status", "En cola", 0);
        while (!downloads.tryAcquire(1, TimeUnit.SECONDS)) if (cancelled[0]) return;
        try {
            if (cancelled[0]) return;
            jobDir.mkdirs();
            boolean trimmed = start != null || end != null;
            List<String> args = new ArrayList<>(Arrays.asList("--no-playlist", "--no-warnings", "--newline", "--progress",
                    "--restrict-filenames", "--trim-filenames", "80", "-P", jobDir.getAbsolutePath(), "-o", "%(title).60s_%(id)s.%(ext)s",
                    "--progress-template", "download:PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s"));
            if (type.equals("mp3")) {
                Collections.addAll(args, "-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", quality + "K");
            } else if (type.equals("mp4")) {
                String format = "bv*+ba/b";
                if (new URI(url).getHost().matches("(.*\\.)?tiktok\\.com")) {
                    format = "1".equals(r.query.get("nowm"))
                            ? "bv*[format_note!*=?watermarked]+ba/b[format_note!*=?watermarked]" : "download/bv*+ba/b";
                }
                String codec = Integer.parseInt(quality) <= 1080 ? ",vcodec:h264,acodec:aac" : "";
                Collections.addAll(args, "-f", format, "-S", "res:" + quality + codec, "--merge-output-format", "mp4", "--remux-video", "mp4");
            } else {
                Collections.addAll(args, "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs",
                        lang + "," + lang + "-orig," + lang + "-419," + lang + "-ES," + lang + "-US," + lang + "-BR", "--convert-subs", "srt");
            }
            if (trimmed && !type.equals("srt")) {
                Collections.addAll(args, "--download-sections",
                        "*" + (start == null ? 0 : start) + "-" + (end == null ? "inf" : String.valueOf(end)), "--force-keyframes-at-cuts");
            }
            stage(out, "status", trimmed ? "Recortando" : "Preparando", 0);
            engine.run(job, url, args, line -> progress(out, line));
            if (cancelled[0]) return;

            File made = null;
            File[] files = jobDir.listFiles();
            if (files != null) for (File f : files) if (f.getName().toLowerCase(Locale.ROOT).endsWith("." + type)) made = f;
            if (made == null) { fail(out, type.equals("srt") ? "No hay subtítulos en ese idioma." : "No se generó el archivo."); return; }
            if (type.equals("srt") && trimmed && trimSrt(made, start == null ? 0 : start, end == null ? Double.MAX_VALUE : end) == 0) {
                fail(out, "No hay subtítulos dentro del rango elegido."); return;
            }
            event(out, "done", new JSONObject().put("name", made.getName()).put("size", made.length())
                    .put("url", "/files/" + job + "/" + URLEncoder.encode(made.getName(), "UTF-8").replace("+", "%20")));
        } catch (Exception e) {
            if (!cancelled[0]) fail(out, friendly(e.getMessage()));
        } finally {
            downloads.release();
            synchronized (cancelled) {
                if (cancelled[0]) delete(jobDir);
                cancelled[0] = true; // terminado: ya no hay nada que cancelar
            }
            try { socket.shutdownInput(); } catch (IOException ignored) { }
        }
    }

    private static void progress(OutputStream out, String line) {
        try {
            if (line.startsWith("PROG|")) {
                String[] p = line.split("\\|", -1);
                double percent = 0;
                try { percent = Double.parseDouble(p[1].replace("%", "").trim()); } catch (NumberFormatException ignored) { }
                event(out, "progress", new JSONObject().put("stage", "Descargando").put("percent", percent)
                        .put("speed", p.length > 2 ? p[2].trim() : "").put("eta", p.length > 3 ? p[3].trim() : ""));
            } else if (line.startsWith("[Merger]")) {
                stage(out, "status", "Uniendo audio y video", 99);
            } else if (line.matches("^\\[(ExtractAudio|VideoRemuxer|SubtitlesConvertor)\\].*")) {
                stage(out, "status", "Convirtiendo con ffmpeg", 99);
            }
        } catch (Exception ignored) { }
    }

    private static double seconds(String stamp) {
        double total = 0;
        for (String part : stamp.trim().split(" ")[0].replace(',', '.').split(":")) total = total * 60 + Double.parseDouble(part);
        return total;
    }

    private static String stamp(double s) {
        long ms = Math.round(s * 1000);
        return String.format(Locale.ROOT, "%02d:%02d:%02d,%03d", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000);
    }

    private static int trimSrt(File file, double start, double end) throws IOException {
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        try (InputStream in = new FileInputStream(file)) { copy(in, raw, 10_000_000); }
        StringBuilder result = new StringBuilder();
        int count = 0;
        for (String block : raw.toString("UTF-8").replace("\r", "").split("\n\n+")) {
            String[] lines = block.split("\n");
            for (int i = 0; i < lines.length; i++) {
                if (!lines[i].contains("-->")) continue;
                String[] range = lines[i].split("-->");
                double a = seconds(range[0]), b = seconds(range[1]);
                if (b > start && a < end) {
                    result.append(++count).append('\n').append(stamp(Math.max(a, start) - start)).append(" --> ").append(stamp(Math.min(b, end) - start)).append('\n');
                    for (int k = i + 1; k < lines.length; k++) result.append(lines[k]).append('\n');
                    result.append('\n');
                }
                break;
            }
        }
        try (OutputStream o = new FileOutputStream(file)) { o.write(result.toString().getBytes(StandardCharsets.UTF_8)); }
        return count;
    }

    /* ---------- mezcla y archivos ---------- */
    private void mix(Request r, OutputStream out) throws Exception {
        long length = Long.parseLong(r.headers.getOrDefault("content-length", "0"));
        if (!r.method.equals("POST") || length <= 0 || length > 400L * 1024 * 1024) { json(out, 400, new JSONObject().put("error", "No se pudo crear el MP3.")); return; }
        String job = UUID.randomUUID().toString();
        File jobDir = new File(dir, job);
        jobDir.mkdirs();
        File input = new File(jobDir, r.headers.getOrDefault("content-type", "").contains("mp4") ? "grabacion.mp4" : "grabacion.webm");
        try (OutputStream file = new FileOutputStream(input)) { copy(r.body, file, length); }
        try {
            engine.run(job, "file://" + input.getAbsolutePath(), Arrays.asList("--enable-file-urls", "--no-warnings", "-x", "--audio-format", "mp3",
                    "--audio-quality", "320K", "-P", jobDir.getAbsolutePath(), "-o", "mi_mix.%(ext)s"), null);
            if (!new File(jobDir, "mi_mix.mp3").isFile()) throw new IOException("sin archivo");
        } catch (Exception e) {
            delete(jobDir);
            json(out, 422, new JSONObject().put("error", "No se pudo crear el MP3."));
            return;
        }
        input.delete();
        json(out, 200, new JSONObject().put("url", "/files/" + job + "/mi_mix.mp3"));
    }

    /* ---------- comprimir un video del celular ---------- */
    private final Map<String, JSONObject> squeezes = new ConcurrentHashMap<>();

    /** POST sube el video y empieza; GET ?job= pregunta cómo va; con cancel=1 lo detiene. */
    private void compress(Request r, OutputStream out) throws Exception {
        if (!r.method.equals("POST")) {
            String job = r.query.getOrDefault("job", "");
            if ("1".equals(r.query.get("cancel")) && squeezes.containsKey(job)) engine.cancel(job);
            JSONObject state = squeezes.get(job);
            if (state == null) json(out, 404, new JSONObject().put("error", "Ese trabajo ya no existe."));
            else json(out, 200, state);
            return;
        }
        long length = Long.parseLong(r.headers.getOrDefault("content-length", "0"));
        if (length <= 0 || length > 1500L * 1024 * 1024 || dir.getUsableSpace() > 0 && dir.getUsableSpace() < length * 2) {
            json(out, 400, new JSONObject().put("error", "El video es demasiado grande o falta espacio en el celular."));
            return;
        }
        String job = UUID.randomUUID().toString();
        File jobDir = new File(dir, job);
        jobDir.mkdirs();
        // extensión .webm para que siempre se convierta; ffmpeg reconoce el formato real por el contenido
        File input = new File(jobDir, "original.webm");
        try (OutputStream file = new FileOutputStream(input)) { copy(r.body, file, length); }
        String name = r.query.getOrDefault("name", "video").replaceAll("\\.[^.]*$", "").replaceAll("[^A-Za-z0-9 _-]", "").trim();
        name = (name.isEmpty() ? "video" : name.substring(0, Math.min(40, name.length()))).replace(' ', '_') + "_reducido";
        squeezes.put(job, new JSONObject().put("done", false));
        String made = name;
        boolean small = !"good".equals(r.query.get("level"));
        pool.execute(() -> squeeze(job, jobDir, input, made, length, small));
        json(out, 200, new JSONObject().put("job", job));
    }

    private void squeeze(String job, File jobDir, File input, String name, long before, boolean small) {
        String side = small ? "480" : "720";
        String scale = "scale='if(gt(iw,ih),-2,trunc(min(" + side + ",iw)/2)*2)':'if(gt(iw,ih),trunc(min(" + side + ",ih)/2)*2,-2)'";
        String args = "VideoConvertor:-vf \"" + scale + "\" -c:v libx264 -preset veryfast -crf " + (small ? "30" : "27")
                + " -pix_fmt yuv420p -c:a aac -b:a " + (small ? "96k" : "128k") + " -movflags +faststart";
        JSONObject state = new JSONObject();
        try {
            try {
                engine.run(job, "file://" + input.getAbsolutePath(), Arrays.asList("--enable-file-urls", "--no-warnings",
                        "--recode-video", "mp4", "--postprocessor-args", args, "-P", jobDir.getAbsolutePath(), "-o", name + ".%(ext)s"), null);
                File result = new File(jobDir, name + ".mp4");
                if (!result.isFile() || result.length() == 0) throw new IOException("sin archivo");
                input.delete();
                state.put("url", "/files/" + job + "/" + result.getName()).put("before", before).put("after", result.length());
            } catch (Exception e) {
                delete(jobDir);
                state.put("error", "No se pudo comprimir este video.");
            }
            squeezes.put(job, state.put("done", true));
        } catch (org.json.JSONException ignored) { }
    }

    /** Devuelve el archivo de una dirección /files/..., o null si no es válida. */
    public File fileFor(String path) {
        String[] p = path.split("/");
        if (p.length != 4 || !p[2].matches("[0-9a-f-]{36}") || p[3].startsWith(".")) return null;
        File f = new File(new File(dir, p[2]), p[3]);
        return f.isFile() ? f : null;
    }

    private static final Pattern RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");

    private void file(Request r, OutputStream out) throws IOException {
        File f = fileFor(r.path);
        if (f == null) { text(out, 404, "El archivo expiró o no existe."); return; }
        long size = f.length(), from = 0, to = size - 1;
        Matcher m = RANGE.matcher(r.headers.getOrDefault("range", ""));
        boolean partial = m.matches();
        if (partial) {
            if (!m.group(1).isEmpty()) {
                from = Long.parseLong(m.group(1));
                if (!m.group(2).isEmpty()) to = Math.min(to, Long.parseLong(m.group(2)));
            } else if (!m.group(2).isEmpty()) from = Math.max(0, size - Long.parseLong(m.group(2)));
            if (from > to) { head(out, 416, null, 0, "Content-Range: bytes */" + size); return; }
        }
        List<String> extra = new ArrayList<>();
        extra.add("Accept-Ranges: bytes");
        if (partial) extra.add("Content-Range: bytes " + from + "-" + to + "/" + size);
        if (!"1".equals(r.query.get("play"))) extra.add("Content-Disposition: attachment");
        head(out, partial ? 206 : 200, mime(f.getName()), to - from + 1, extra.toArray(new String[0]));
        try (InputStream in = new FileInputStream(f)) {
            for (long left = from; left > 0; ) left -= in.skip(left);
            copy(in, out, to - from + 1);
        }
    }

    private static void delete(File f) {
        File[] children = f.listFiles();
        if (children != null) for (File c : children) delete(c);
        f.delete();
    }

    private void clean() {
        File[] jobs = dir.listFiles();
        if (jobs != null) for (File job : jobs) if (System.currentTimeMillis() - job.lastModified() > FILE_TTL) delete(job);
    }
}
