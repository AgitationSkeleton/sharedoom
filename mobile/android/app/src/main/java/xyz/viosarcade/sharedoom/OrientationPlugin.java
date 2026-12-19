package xyz.viosarcade.sharedoom;

import android.content.pm.ActivityInfo;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// The screen's way round, asked by the page (src/input/orientation.js) for touch splitscreen: the
// app is held landscape either way up (AndroidManifest.xml); two players at either end of a phone
// held upright need portrait. mode: "portrait" (upright, either way up), "landscape", "auto" (the
// device's sensor, as the user allows rotation), anything else: the app's own landscape again.
@CapacitorPlugin(name = "ShareOrientation")
public class OrientationPlugin extends Plugin {
    @PluginMethod
    public void set(PluginCall call) {
        String mode = call.getString("mode", "app");
        int o = "portrait".equals(mode) ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            : "auto".equals(mode) ? ActivityInfo.SCREEN_ORIENTATION_FULL_USER
            : ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
        getActivity().runOnUiThread(() -> getActivity().setRequestedOrientation(o));
        call.resolve();
    }
}
