package app.scrolliamo;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import androidx.core.content.ContextCompat;

/**
 * Android only allows screen capture while a visible "ongoing" notification is shown.
 * This service is that notification, and it keeps the app alive while you scroll elsewhere.
 */
public class ScreenShareService extends Service {

    static final String ACTION_START = "app.scrolliamo.START";
    static final String ACTION_STOP = "app.scrolliamo.STOP";
    static final String ACTION_REFRESH = "app.scrolliamo.REFRESH";
    /** The red "hang up": stop sharing AND leave the call. */
    static final String ACTION_END = "app.scrolliamo.END";
    private static final String CHANNEL = "sharing";
    private static final int NOTIFICATION_ID = 7;

    interface StartResult {
        void done(boolean ok, int width, int height, String error);
    }

    static volatile StartResult pending;
    static volatile boolean running;
    private Notification notification;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            ScreenSharePlugin.stopFromOutside("notification");
            return START_NOT_STICKY;
        }
        if (ACTION_END.equals(action)) {
            ScreenSharePlugin.hangUpFromOutside();
            if (!running) stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_REFRESH.equals(action)) {
            if (running && notification != null) goForeground();
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(action)) {
            if (!running) stopSelf();
            return START_NOT_STICKY;
        }

        notification = buildNotification(
            intent.getStringExtra("title"),
            intent.getStringExtra("text"),
            intent.getStringExtra("stopLabel"),
            intent.getStringExtra("endLabel"),
            intent.getStringExtra("person")
        );
        final StartResult result = pending;
        pending = null;
        try {
            goForeground();
        } catch (Throwable t) {
            Log.e(RtcEngine.TAG, "could not enter foreground", t);
            if (result != null) result.done(false, 0, 0, String.valueOf(t.getMessage()));
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        Intent permission = Build.VERSION.SDK_INT >= 33
            ? intent.getParcelableExtra("permission", Intent.class)
            : intent.<Intent>getParcelableExtra("permission");
        RtcEngine.get(this).startCapture(
            permission,
            new RtcEngine.Result<int[]>() {
                @Override
                public void ok(int[] size) {
                    if (result != null) result.done(true, size[0], size[1], null);
                }

                @Override
                public void fail(String message) {
                    if (result != null) result.done(false, 0, 0, message);
                    running = false;
                    stopForeground(STOP_FOREGROUND_REMOVE);
                    stopSelf();
                }
            }
        );
        return START_NOT_STICKY;
    }

    /** Declares what the app is doing in the background: always the screen, plus mic/camera when allowed. */
    private void goForeground() {
        if (Build.VERSION.SDK_INT < 29) {
            startForeground(NOTIFICATION_ID, notification);
            return;
        }
        int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
        if (Build.VERSION.SDK_INT >= 30) {
            int extra = 0;
            if (granted(Manifest.permission.RECORD_AUDIO)) extra |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (granted(Manifest.permission.CAMERA)) extra |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
            if (extra != 0) {
                try {
                    startForeground(NOTIFICATION_ID, notification, type | extra);
                    return;
                } catch (Throwable t) {
                    Log.w(RtcEngine.TAG, "mic/camera in background not allowed right now, continuing with screen only", t);
                }
            }
        }
        startForeground(NOTIFICATION_ID, notification, type);
    }

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED;
    }

    static PendingIntent hangUpIntent(android.content.Context context) {
        return PendingIntent.getService(
            context,
            2,
            new Intent(context, ScreenShareService.class).setAction(ACTION_END),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
    }

    private Notification buildNotification(String title, String text, String stopLabel, String endLabel, String person) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Screen sharing", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
        PendingIntent open = PendingIntent.getActivity(
            this,
            0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        PendingIntent stop = PendingIntent.getService(
            this,
            1,
            new Intent(this, ScreenShareService.class).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        String safeTitle = title == null ? "Scrolliamo" : title;
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_share)
            .setContentTitle(safeTitle)
            .setContentText(text == null ? "" : text)
            .setColor(0xFFFF4D8D)
            .setOngoing(true)
            .setWhen(System.currentTimeMillis())
            .setUsesChronometer(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setContentIntent(open)
            .addAction(0, stopLabel == null ? "Stop sharing" : stopLabel, stop);
        PendingIntent end = hangUpIntent(this);
        if (Build.VERSION.SDK_INT >= 31) {
            // Android's own "ongoing call" look: the friend's name, a red hang-up button, and a call
            // mark in the status bar while you are in another app.
            try {
                Person who = new Person.Builder().setName(person == null || person.isEmpty() ? "Scrolliamo" : person).setImportant(true).build();
                b.setContentText(safeTitle).setStyle(NotificationCompat.CallStyle.forOngoingCall(who, end));
                return b.build();
            } catch (Throwable t) {
                Log.w(RtcEngine.TAG, "call style not available, using plain buttons", t);
            }
        }
        return b.addAction(0, endLabel == null ? "End call" : endLabel, end).build();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        RtcEngine.get(this).refreshSize();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // App swiped away from recents: never keep capturing behind the user's back.
        ScreenSharePlugin.stopFromOutside("closed");
        RtcEngine.get(this).stopCapture(null);
        running = false;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        super.onDestroy();
    }
}
