package app.scrolliamo;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.IceCandidate;
import org.webrtc.PeerConnection;

/** The bridge between the web interface and the native screen sharing. */
@CapacitorPlugin(
    name = "ScreenShare",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class ScreenSharePlugin extends Plugin implements RtcEngine.Events {

    private static final String[][] APPS = {
        { "com.instagram.android", "Instagram" },
        { "com.zhiliaoapp.musically", "TikTok" },
        { "com.ss.android.ugc.trill", "TikTok" },
        { "com.google.android.youtube", "YouTube" },
        { "com.facebook.katana", "Facebook" },
        { "com.snapchat.android", "Snapchat" }
    };

    private static volatile ScreenSharePlugin instance;
    private RtcEngine engine;

    @Override
    public void load() {
        instance = this;
        engine = RtcEngine.get(getContext());
        engine.events = this;
    }

    // ── screen sharing ────────────────────────────────────────────────

    @PluginMethod
    public void start(PluginCall call) {
        if (engine.isCapturing()) {
            call.resolve(size(engine.width(), engine.height()));
            return;
        }
        // The "sharing" notification is where the Stop button lives, so ask to show it (Android 13+).
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "afterNotifications");
            return;
        }
        askConsent(call);
    }

    @PermissionCallback
    private void afterNotifications(PluginCall call) {
        askConsent(call);
    }

    private void askConsent(PluginCall call) {
        MediaProjectionManager manager = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        Intent intent = Build.VERSION.SDK_INT >= 34 ? Api34.wholeScreenIntent(manager) : manager.createScreenCaptureIntent();
        startActivityForResult(call, intent, "onConsent");
    }

    @ActivityCallback
    private void onConsent(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Screen sharing permission denied", "DENIED");
            return;
        }
        engine.configure(
            parseIceServers(call.getArray("iceServers")),
            call.getInt("maxSide", 720),
            call.getInt("fps", 30),
            call.getInt("maxBitrate", 3_000_000)
        );
        ScreenShareService.pending = (ok, width, height, error) -> {
            if (ok) call.resolve(size(width, height));
            else call.reject(error == null ? "Could not start screen sharing" : error);
        };
        Intent service = new Intent(getContext(), ScreenShareService.class)
            .setAction(ScreenShareService.ACTION_START)
            .putExtra("permission", result.getData())
            .putExtra("title", call.getString("title"))
            .putExtra("text", call.getString("text"))
            .putExtra("stopLabel", call.getString("stopLabel"))
            .putExtra("endLabel", call.getString("endLabel"))
            .putExtra("person", call.getString("person"));
        try {
            ContextCompat.startForegroundService(getContext(), service);
        } catch (Throwable t) {
            ScreenShareService.pending = null;
            call.reject("Could not start the sharing service: " + t.getMessage());
        }
    }

    private static JSObject size(int width, int height) {
        JSObject o = new JSObject();
        o.put("width", width);
        o.put("height", height);
        return o;
    }

    private static List<PeerConnection.IceServer> parseIceServers(JSArray array) {
        List<PeerConnection.IceServer> servers = new ArrayList<>();
        if (array == null) return servers;
        try {
            for (int i = 0; i < array.length(); i++) {
                JSONObject s = array.getJSONObject(i);
                JSONArray urlArray = s.optJSONArray("urls");
                List<String> urls = new ArrayList<>();
                if (urlArray != null) for (int j = 0; j < urlArray.length(); j++) urls.add(urlArray.getString(j));
                if (urls.isEmpty()) continue;
                PeerConnection.IceServer.Builder b = PeerConnection.IceServer.builder(urls);
                if (!s.isNull("username")) b.setUsername(s.optString("username"));
                if (!s.isNull("credential")) b.setPassword(s.optString("credential"));
                servers.add(b.createIceServer());
            }
        } catch (Exception e) {
            android.util.Log.w(RtcEngine.TAG, "bad ice servers", e);
        }
        return servers;
    }

    @PluginMethod
    public void createOffer(PluginCall call) {
        engine.createOffer(
            call.getString("peerId", ""),
            new RtcEngine.Result<String>() {
                @Override
                public void ok(String sdp) {
                    JSObject o = new JSObject();
                    o.put("sdp", sdp);
                    call.resolve(o);
                }

                @Override
                public void fail(String message) {
                    call.reject(message);
                }
            }
        );
    }

    @PluginMethod
    public void setAnswer(PluginCall call) {
        engine.setAnswer(
            call.getString("peerId", ""),
            call.getString("sdp", ""),
            new RtcEngine.Result<Void>() {
                @Override
                public void ok(Void v) {
                    call.resolve();
                }

                @Override
                public void fail(String message) {
                    call.reject(message);
                }
            }
        );
    }

    @PluginMethod
    public void addIceCandidate(PluginCall call) {
        String candidate = call.getString("candidate", "");
        if (candidate != null && !candidate.isEmpty()) {
            engine.addIce(
                call.getString("peerId", ""),
                new IceCandidate(call.getString("sdpMid"), call.getInt("sdpMLineIndex", 0), candidate)
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void closePeer(PluginCall call) {
        engine.closePeer(call.getString("peerId", ""));
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        engine.stopCapture(() -> {
            stopService();
            call.resolve();
        });
    }

    private void stopService() {
        try {
            getContext().stopService(new Intent(getContext(), ScreenShareService.class));
        } catch (Throwable ignored) {}
    }

    /** Stop requested from outside the web UI: the notification button, or the app being closed. */
    static void stopFromOutside(String reason) {
        ScreenSharePlugin p = instance;
        if (p == null) return;
        p.engine.stopCapture(() -> {
            p.stopService();
            p.onStopped(reason);
        });
    }

    /** The red "hang up" outside the app (notification, floating window): stop sharing and end the call. */
    static void hangUpFromOutside() {
        ScreenSharePlugin p = instance;
        if (p == null) return;
        p.engine.stopCapture(() -> {
            p.stopService();
            p.notifyListeners("hangup", new JSObject());
            Activity activity = p.getActivity();
            if (activity != null) {
                // First a moment for the web layer to tell the friend, then the floating window
                // (which has nothing left to show) goes away.
                new Handler(Looper.getMainLooper()).postDelayed(
                    () -> {
                        try {
                            if (Build.VERSION.SDK_INT >= 26 && activity.isInPictureInPictureMode()) activity.finishAndRemoveTask();
                        } catch (Throwable ignored) {}
                    },
                    900
                );
            }
        });
    }

    // ── events to the web layer ───────────────────────────────────────

    @Override
    public void onIce(String peerId, IceCandidate c) {
        JSObject o = new JSObject();
        o.put("peerId", peerId);
        o.put("candidate", c.sdp);
        o.put("sdpMid", c.sdpMid);
        o.put("sdpMLineIndex", c.sdpMLineIndex);
        notifyListeners("ice", o);
    }

    @Override
    public void onPeerState(String peerId, String state) {
        JSObject o = new JSObject();
        o.put("peerId", peerId);
        o.put("state", state);
        notifyListeners("peerState", o);
    }

    @Override
    public void onStopped(String reason) {
        stopService();
        JSObject o = new JSObject();
        o.put("reason", reason);
        notifyListeners("stopped", o);
    }

    static void notifyPip(boolean active) {
        ScreenSharePlugin p = instance;
        if (p == null) return;
        JSObject o = new JSObject();
        o.put("active", active);
        p.notifyListeners("pip", o);
    }

    // ── small native helpers ──────────────────────────────────────────

    /** While sharing with camera/mic on, leaving the app shrinks it to a floating window. */
    @PluginMethod
    public void setPip(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        String endLabel = call.getString("endLabel", "End call");
        Activity activity = getActivity();
        if (activity instanceof MainActivity) activity.runOnUiThread(() -> ((MainActivity) activity).setPipEnabled(enabled, endLabel));
        // Mic/camera permissions may have been granted since the service started: let it re-declare them.
        if (ScreenShareService.running) {
            try {
                getContext().startService(new Intent(getContext(), ScreenShareService.class).setAction(ScreenShareService.ACTION_REFRESH));
            } catch (Throwable ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
        call.resolve();
    }

    @PluginMethod
    public void listApps(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        JSArray apps = new JSArray();
        List<String> seen = new ArrayList<>();
        for (String[] app : APPS) {
            if (seen.contains(app[1]) || pm.getLaunchIntentForPackage(app[0]) == null) continue;
            seen.add(app[1]);
            JSObject o = new JSObject();
            o.put("id", app[0]);
            o.put("label", app[1]);
            apps.put(o);
        }
        JSObject out = new JSObject();
        out.put("apps", apps);
        call.resolve(out);
    }

    @PluginMethod
    public void openApp(PluginCall call) {
        String id = call.getString("id", "");
        Intent launch = getContext().getPackageManager().getLaunchIntentForPackage(id);
        if (launch == null) {
            call.reject("App not installed");
            return;
        }
        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            if (activity instanceof MainActivity) ((MainActivity) activity).enterPipIfEnabled();
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(launch);
        });
        call.resolve();
    }

    /** Opens a web address in the phone's browser (used to download a newer version of the app). */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !url.startsWith("https://")) {
            call.reject("Bad address");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (Throwable t) {
            call.reject("No browser found");
        }
    }
}
