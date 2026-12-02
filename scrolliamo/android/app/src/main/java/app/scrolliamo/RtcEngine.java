package app.scrolliamo;

import android.content.Context;
import android.content.Intent;
import android.graphics.Rect;
import android.media.projection.MediaProjection;
import android.os.Build;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.WindowManager;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpParameters;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpSender;
import org.webrtc.ScreenCapturerAndroid;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

/**
 * Captures the phone screen and sends it straight to the other phone (WebRTC).
 * The web layer decides who to talk to; this class only does capture + transport.
 */
final class RtcEngine {

    static final String TAG = "Scrolliamo";

    interface Events {
        void onIce(String peerId, IceCandidate candidate);
        void onPeerState(String peerId, String state);
        void onStopped(String reason);
    }

    interface Result<T> {
        void ok(T value);
        void fail(String message);
    }

    private static final class Peer {
        PeerConnection pc;
        RtpSender sender;
        boolean remoteSet;
        final List<IceCandidate> pending = new ArrayList<>();
    }

    private static RtcEngine instance;

    static synchronized RtcEngine get(Context context) {
        if (instance == null) instance = new RtcEngine(context.getApplicationContext());
        return instance;
    }

    private final Context app;
    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private final Map<String, Peer> peers = new HashMap<>();
    private EglBase egl;
    private PeerConnectionFactory factory;
    private ScreenCapturerAndroid capturer;
    private SurfaceTextureHelper helper;
    private VideoSource source;
    private VideoTrack track;

    private List<PeerConnection.IceServer> iceServers = new ArrayList<>();
    private int maxSide = 720;
    private int fps = 30;
    private int maxBitrate = 3_000_000;
    private volatile boolean capturing;
    private volatile int width;
    private volatile int height;
    volatile Events events;

    private RtcEngine(Context app) {
        this.app = app;
    }

    boolean isCapturing() {
        return capturing;
    }

    int width() {
        return width;
    }

    int height() {
        return height;
    }

    void configure(List<PeerConnection.IceServer> servers, int maxSide, int fps, int maxBitrate) {
        exec.execute(() -> {
            this.iceServers = servers;
            this.maxSide = maxSide;
            this.fps = fps;
            this.maxBitrate = maxBitrate;
        });
    }

    private void ensureFactory() {
        if (factory != null) return;
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions());
        egl = EglBase.create();
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, false))
            .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()))
            .createPeerConnectionFactory();
    }

    /** Screen size scaled down so the short side is at most maxSide, rounded for the video encoder. */
    private int[] captureSize() {
        WindowManager wm = (WindowManager) app.getSystemService(Context.WINDOW_SERVICE);
        int w;
        int h;
        if (Build.VERSION.SDK_INT >= 30) {
            Rect b = wm.getMaximumWindowMetrics().getBounds();
            w = b.width();
            h = b.height();
        } else {
            DisplayMetrics dm = new DisplayMetrics();
            wm.getDefaultDisplay().getRealMetrics(dm);
            w = dm.widthPixels;
            h = dm.heightPixels;
        }
        float scale = Math.min(1f, maxSide / (float) Math.min(w, h));
        int cw = Math.max(16, Math.round(w * scale / 16f) * 16);
        int ch = Math.max(16, Math.round(h * scale / 16f) * 16);
        return new int[] { cw, ch };
    }

    /** Must be called while the foreground service is running (Android requires it for screen capture). */
    void startCapture(Intent permission, Result<int[]> result) {
        exec.execute(() -> {
            try {
                ensureFactory();
                stopCaptureInternal();
                int[] size = captureSize();
                capturer = new ScreenCapturerAndroid(
                    permission,
                    new MediaProjection.Callback() {
                        @Override
                        public void onStop() {
                            // The system (or the user, from the status bar) ended the capture.
                            Log.i(TAG, "screen capture revoked by the system");
                            exec.execute(() -> {
                                if (!capturing) return;
                                stopCaptureInternal();
                                Events e = events;
                                if (e != null) e.onStopped("system");
                            });
                        }
                    }
                );
                helper = SurfaceTextureHelper.create("ScreenCapture", egl.getEglBaseContext());
                // "false" = treat it like video, not like slides: reels are motion, smoothness matters.
                source = factory.createVideoSource(false);
                capturer.initialize(helper, app, source.getCapturerObserver());
                capturer.startCapture(size[0], size[1], fps);
                track = factory.createVideoTrack("screen", source);
                track.setEnabled(true);
                width = size[0];
                height = size[1];
                capturing = true;
                Log.i(TAG, "capturing " + width + "x" + height + "@" + fps);
                result.ok(size);
            } catch (Throwable t) {
                Log.e(TAG, "startCapture failed", t);
                stopCaptureInternal();
                result.fail(String.valueOf(t.getMessage()));
            }
        });
    }

    /** Device rotated: follow the new shape so the picture is not letterboxed. */
    void refreshSize() {
        exec.execute(() -> {
            if (!capturing || capturer == null) return;
            int[] size = captureSize();
            if (size[0] == width && size[1] == height) return;
            width = size[0];
            height = size[1];
            try {
                capturer.changeCaptureFormat(width, height, fps);
            } catch (Throwable t) {
                Log.w(TAG, "changeCaptureFormat failed", t);
            }
        });
    }

    void stopCapture(Runnable done) {
        exec.execute(() -> {
            stopCaptureInternal();
            if (done != null) done.run();
        });
    }

    private void stopCaptureInternal() {
        capturing = false;
        for (String id : new ArrayList<>(peers.keySet())) closePeerInternal(id);
        try {
            if (capturer != null) {
                capturer.stopCapture();
                capturer.dispose();
            }
        } catch (Throwable t) {
            Log.w(TAG, "stopping capturer", t);
        }
        capturer = null;
        if (track != null) track.dispose();
        track = null;
        if (source != null) source.dispose();
        source = null;
        if (helper != null) helper.dispose();
        helper = null;
    }

    void createOffer(String peerId, Result<String> result) {
        exec.execute(() -> {
            if (!capturing || track == null) {
                result.fail("not sharing");
                return;
            }
            closePeerInternal(peerId);
            PeerConnection.RTCConfiguration cfg = new PeerConnection.RTCConfiguration(iceServers);
            cfg.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
            cfg.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
            final Peer peer = new Peer();
            peer.pc = factory.createPeerConnection(cfg, new Observer(peerId));
            if (peer.pc == null) {
                result.fail("could not create connection");
                return;
            }
            peers.put(peerId, peer);
            peer.sender = peer.pc.addTrack(track, Collections.singletonList("screen"));
            // Start sharp instead of ramping up from a blurry picture; the estimator still adapts down.
            peer.pc.setBitrate(300_000, Math.min(1_500_000, maxBitrate), maxBitrate);
            peer.pc.createOffer(
                new Sdp() {
                    @Override
                    public void onCreateSuccess(SessionDescription offer) {
                        exec.execute(() -> {
                            if (peers.get(peerId) != peer) return;
                            peer.pc.setLocalDescription(
                                new Sdp() {
                                    @Override
                                    public void onSetSuccess() {
                                        exec.execute(() -> tune(peer));
                                        result.ok(offer.description);
                                    }

                                    @Override
                                    public void onSetFailure(String error) {
                                        result.fail(error);
                                    }
                                },
                                offer
                            );
                        });
                    }

                    @Override
                    public void onCreateFailure(String error) {
                        result.fail(error);
                    }
                },
                new MediaConstraints()
            );
        });
    }

    private void tune(Peer peer) {
        try {
            RtpParameters params = peer.sender.getParameters();
            for (RtpParameters.Encoding e : params.encodings) {
                e.maxBitrateBps = maxBitrate;
                e.maxFramerate = fps;
            }
            params.degradationPreference = RtpParameters.DegradationPreference.BALANCED;
            peer.sender.setParameters(params);
        } catch (Throwable t) {
            Log.w(TAG, "could not tune the encoder", t);
        }
    }

    void setAnswer(String peerId, String sdp, Result<Void> result) {
        exec.execute(() -> {
            final Peer peer = peers.get(peerId);
            if (peer == null) {
                result.fail("unknown peer");
                return;
            }
            peer.pc.setRemoteDescription(
                new Sdp() {
                    @Override
                    public void onSetSuccess() {
                        exec.execute(() -> {
                            peer.remoteSet = true;
                            for (IceCandidate c : peer.pending) peer.pc.addIceCandidate(c);
                            peer.pending.clear();
                        });
                        result.ok(null);
                    }

                    @Override
                    public void onSetFailure(String error) {
                        result.fail(error);
                    }
                },
                new SessionDescription(SessionDescription.Type.ANSWER, sdp)
            );
        });
    }

    void addIce(String peerId, IceCandidate candidate) {
        exec.execute(() -> {
            Peer peer = peers.get(peerId);
            if (peer == null) return;
            if (peer.remoteSet) peer.pc.addIceCandidate(candidate);
            else peer.pending.add(candidate);
        });
    }

    void closePeer(String peerId) {
        exec.execute(() -> closePeerInternal(peerId));
    }

    private void closePeerInternal(String peerId) {
        Peer peer = peers.remove(peerId);
        if (peer == null) return;
        try {
            peer.pc.dispose();
        } catch (Throwable t) {
            Log.w(TAG, "closing peer", t);
        }
    }

    private final class Observer implements PeerConnection.Observer {

        private final String peerId;

        Observer(String peerId) {
            this.peerId = peerId;
        }

        @Override
        public void onIceCandidate(IceCandidate candidate) {
            Events e = events;
            if (e != null) e.onIce(peerId, candidate);
        }

        @Override
        public void onConnectionChange(PeerConnection.PeerConnectionState state) {
            Log.i(TAG, "peer " + peerId + " " + state);
            Events e = events;
            if (e != null) e.onPeerState(peerId, state.name().toLowerCase());
        }

        @Override
        public void onSignalingChange(PeerConnection.SignalingState state) {}

        @Override
        public void onIceConnectionChange(PeerConnection.IceConnectionState state) {}

        @Override
        public void onIceConnectionReceivingChange(boolean receiving) {}

        @Override
        public void onIceGatheringChange(PeerConnection.IceGatheringState state) {}

        @Override
        public void onIceCandidatesRemoved(IceCandidate[] candidates) {}

        @Override
        public void onAddStream(MediaStream stream) {}

        @Override
        public void onRemoveStream(MediaStream stream) {}

        @Override
        public void onDataChannel(DataChannel channel) {}

        @Override
        public void onRenegotiationNeeded() {}

        @Override
        public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) {}
    }

    private abstract static class Sdp implements SdpObserver {

        @Override
        public void onCreateSuccess(SessionDescription description) {}

        @Override
        public void onSetSuccess() {}

        @Override
        public void onCreateFailure(String error) {}

        @Override
        public void onSetFailure(String error) {}
    }
}
