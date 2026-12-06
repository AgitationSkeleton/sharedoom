// Injected into gamepad test pages: navigator.getGamepads() returns pads the
// test controls (window.__pads), so no real controller is ever read.
//   __padConnect(i, id?)       plug pad i in (fires gamepadconnected); id: its Gamepad.id,
//                              e.g. 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)'
//   __padUnplug(i)             pull it out (fires gamepaddisconnected)
//   __padSet(i, {axes, buttons: {index: true}})   set its state
(() => {
  const pads = [null, null, null, null];
  const make = (i, id) => ({
    index: i, id: id || 'Test pad ' + i + ' (STANDARD GAMEPAD)', connected: true, mapping: 'standard',
    timestamp: 0, axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  });
  const fire = (type, pad) => {
    const e = new Event(type);
    Object.defineProperty(e, 'gamepad', { value: pad });
    window.dispatchEvent(e);
  };
  navigator.getGamepads = () => pads.slice();
  window.__pads = pads;
  window.__padConnect = (i, id) => { pads[i] = make(i, id); fire('gamepadconnected', pads[i]); };
  window.__padUnplug = (i) => { const p = pads[i]; pads[i] = null; if (p) { p.connected = false; fire('gamepaddisconnected', p); } };
  window.__padSet = (i, { axes, buttons } = {}) => {
    const p = pads[i];
    if (!p) return;
    p.axes = axes ? axes.slice() : [0, 0, 0, 0];
    p.buttons.forEach((b, k) => { const on = !!(buttons && buttons[k]); b.pressed = on; b.value = on ? 1 : 0; });
    p.timestamp++;
  };
})();
