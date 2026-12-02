package app.scrolliamo;

import android.app.PictureInPictureParams;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.Rational;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private boolean pipEnabled;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenSharePlugin.class);
        super.onCreate(savedInstanceState);
    }

    private PictureInPictureParams pipParams(boolean autoEnter) {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(new Rational(3, 4));
        if (Build.VERSION.SDK_INT >= 31) {
            b.setAutoEnterEnabled(autoEnter);
            b.setSeamlessResizeEnabled(false);
        }
        return b.build();
    }

    void setPipEnabled(boolean enabled) {
        pipEnabled = enabled;
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                setPictureInPictureParams(pipParams(enabled));
            } catch (Throwable t) {
                Log.w(RtcEngine.TAG, "picture-in-picture not available", t);
            }
        }
    }

    void enterPipIfEnabled() {
        if (!pipEnabled || Build.VERSION.SDK_INT < 26 || isInPictureInPictureMode()) return;
        try {
            enterPictureInPictureMode(pipParams(true));
        } catch (Throwable t) {
            Log.w(RtcEngine.TAG, "could not enter picture-in-picture", t);
        }
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Android 12+ shrinks the app by itself (auto-enter); older versions need a nudge.
        if (Build.VERSION.SDK_INT < 31) enterPipIfEnabled();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, Configuration newConfig) {
        super.onPictureInPictureModeChanged(inPip, newConfig);
        ScreenSharePlugin.notifyPip(inPip);
    }
}
