// Native-only plugin: window.Capacitor.Plugins.KesherNotify
//   .configure({ base, key, live, push }) → { permission, live, push }
//   .status() → { permission, live, connected, push, distributor }
//   .askPermission() → the same state, after Android's question; .setLive({ live }) → the app's own switch
//   .otherAccess() → { enabled }, .openOtherAccess(), .otherList() → { notes: [{ app, title, body, at }] }, .otherClear():
//     other apps' notifications for the Translate block (Android "Notification access", memory only, own screen only).
//   .crashLog() → { name, at, text }: the newest native crash file (kept 3, private files, never sent); .takeCrash() → the last one, once.
//   .allowHub({ origin }) (the app's own screen only): the owner's hub page may use these native parts.
//   .providersPcSet({ json }) / .providersPcWipe({ at? }) (hub page or app): the PC's cloud providers in the Android Keystore store.
//   .providersGet() → { pc, own } and .providersOwnSet({ json }) (the app's own chat page only): never the hub page, never logged.
//   .clear({ id }), .takeOpen() → { path }, and the "open" event ({ path }) when a notification is tapped.
