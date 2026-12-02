package app.scrolliamo;

import android.content.Intent;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import androidx.annotation.RequiresApi;

/** Kept apart so older Android versions never load classes they do not have. */
@RequiresApi(34)
final class Api34 {

    private Api34() {}

    /** Whole-screen capture: one "Start" tap, and switching between apps keeps working. */
    static Intent wholeScreenIntent(MediaProjectionManager manager) {
        return manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay());
    }
}
