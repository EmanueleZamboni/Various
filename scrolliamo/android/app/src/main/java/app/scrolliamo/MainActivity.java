package app.scrolliamo;

import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.res.Configuration;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.Rational;
import com.getcapacitor.BridgeActivity;
import java.util.Collections;

public class MainActivity extends BridgeActivity {

    private boolean pipEnabled;
    private String pipEndLabel = "End call";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ScreenSharePlugin.class);
        super.onCreate(savedInstanceState);
    }

    private PictureInPictureParams pipParams(boolean autoEnter) {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(new Rational(3, 4));
        // A hang-up button right on the floating window (it shows when you tap the window).
        b.setActions(
            Collections.singletonList(
                new RemoteAction(Icon.createWithResource(this, R.drawable.ic_call_end), pipEndLabel, pipEndLabel, ScreenShareService.hangUpIntent(this))
            )
        );
        if (Build.VERSION.SDK_INT >= 31) {
            b.setAutoEnterEnabled(autoEnter);
            b.setSeamlessResizeEnabled(false);
        }
        return b.build();
    }

    void setPipEnabled(boolean enabled, String endLabel) {
        pipEnabled = enabled;
        if (endLabel != null && !endLabel.isEmpty()) pipEndLabel = endLabel;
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
