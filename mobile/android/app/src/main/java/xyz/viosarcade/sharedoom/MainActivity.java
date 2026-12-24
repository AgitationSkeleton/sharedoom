package xyz.viosarcade.sharedoom;

import android.os.Bundle;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

// The game on the whole screen: status and navigation bars hidden, back for a
// moment with a swipe from the edge; landscape either way up
// (AndroidManifest.xml); the screen stays on while the app is open.
//
// Gamepads (USB, Bluetooth): the page reads them with the Gamepad API
// (src/input/gamepad.js), which Android's WebView feeds from the key and
// joystick motion events it receives. Android sends those to the focused view
// only, and nothing is focused until the screen is touched (or after the
// system bars came and went), so a pad could do nothing until a tap. Every pad
// event first gives the WebView the focus, then goes the usual way. (Keyboard
// and mouse need nothing: keys reach the focused WebView, and the mouse is a
// pointer like a finger, with pointer lock where the WebView has it.)
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OrientationPlugin.class);       // (touch splitscreen's portrait: OrientationPlugin.java)
        registerPlugin(LinkPlugin.class);              // (LAN and Bluetooth play: LinkPlugin.java, docs/LINK.md)
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        immersive();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) immersive();
    }

    private static boolean fromPad(int source) {
        return (source & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
            || (source & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
            || (source & InputDevice.SOURCE_DPAD) == InputDevice.SOURCE_DPAD;
    }

    private void focusPage() {
        WebView web = bridge != null ? bridge.getWebView() : null;
        if (web != null && !web.hasFocus()) web.requestFocus();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (fromPad(event.getSource())) focusPage();
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (fromPad(event.getSource())) focusPage();
        return super.dispatchGenericMotionEvent(event);
    }

    private void immersive() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.hide(WindowInsetsCompat.Type.systemBars());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }
}
