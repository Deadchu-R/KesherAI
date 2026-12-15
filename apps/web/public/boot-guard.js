/**
 * Boot guard (2026-12-06, never-crash): a plain script that runs before the app. When the app has not drawn anything
 * a while after the page opened (a white window: the app's code did not load, threw before React drew, or the
 * computer answered too slowly), it shows a short Hebrew/English note with a Reload button instead of a white page,
 * and reloads once by itself first. It has no imports and uses only DOM calls, so it works when nothing else does.
 * The app marks itself as drawn with `window.__kesherBooted = true` (main.tsx).
 */
(function () {
  try {
    var paint = JSON.parse(localStorage.getItem("kesher.look.paint") || "null");
    var hex = /^#[0-9a-f]{6}$/i;
    if (paint && hex.test(paint.bg) && hex.test(paint.text)) {
      var rootStyle = document.documentElement.style;
      var gradient = paint.gradient;
      var background = gradient && hex.test(gradient.from) && hex.test(gradient.to) && Number.isFinite(gradient.angle)
        ? "linear-gradient(" + gradient.angle + "deg, " + gradient.from + ", " + gradient.to + ") fixed"
        : paint.bg;
      rootStyle.setProperty("--boot-background", background);
      rootStyle.setProperty("--boot-text", paint.text);
      rootStyle.colorScheme = paint.light === true ? "light" : "dark";
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", paint.bg);
    }
  } catch {
    /* The app will fetch the look if storage is unavailable. */
  }

  var WAIT_MS = 15000;
  var AUTO_KEY = "kesher-boot-reloaded";
  var he = (function () {
    try {
      return (localStorage.getItem("locale") || document.documentElement.lang || "he") === "he";
    } catch {
      return true;
    }
  })();

  /** Whether the app has drawn: it said so, or React put its own elements in #root. */
  function booted() {
    if (window.__kesherBooted) return true;
    var root = document.getElementById("root");
    return !!root && root.childElementCount > 0 && !root.querySelector("[data-boot-wait]");
  }

  function reload() {
    try {
      sessionStorage.setItem(AUTO_KEY, String(Date.now()));
    } catch {
      /* private mode: reload anyway */
    }
    location.reload();
  }

  /** Shows the note in #root (or the body), once. */
  function showNote(detail) {
    if (document.getElementById("boot-guard-note")) return;
    var box = document.createElement("div");
    box.id = "boot-guard-note";
    box.setAttribute("role", "alert");
    box.style.cssText = "max-width:420px;margin:15vh auto 0;padding:16px;font:15px/1.5 system-ui,sans-serif;text-align:center;overflow-wrap:anywhere;";
    var title = document.createElement("p");
    title.style.cssText = "font-weight:600;margin:0 0 8px;";
    title.textContent = he ? "KesherAI לא נטען עד הסוף" : "KesherAI did not finish loading";
    var text = document.createElement("p");
    text.style.cssText = "margin:0 0 16px;opacity:.75;";
    text.textContent = he
      ? "ייתכן שהמחשב עסוק או שהאפליקציה התעדכנה עכשיו. טעינה מחדש בדרך כלל פותרת את זה."
      : "The computer may be busy, or the app was just updated. Reloading usually fixes it.";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = he ? "טען מחדש" : "Reload";
    btn.style.cssText = "min-height:44px;padding:0 20px;border-radius:8px;border:0;background:#4f7cff;color:#fff;font:inherit;cursor:pointer;";
    btn.onclick = reload;
    box.appendChild(title);
    box.appendChild(text);
    box.appendChild(btn);
    if (detail) {
      var small = document.createElement("p");
      small.dir = "ltr";
      small.style.cssText = "margin:16px 0 0;font-size:12px;opacity:.5;";
      small.textContent = String(detail).slice(0, 200);
      box.appendChild(small);
    }
    var root = document.getElementById("root");
    if (root) {
      root.textContent = "";
      root.appendChild(box);
    } else document.body.appendChild(box);
  }

  /** Not drawn yet: reload once by itself (not twice in a minute), then show the note. */
  function giveUp(detail) {
    if (booted()) return;
    var last = 0;
    try {
      last = Number(sessionStorage.getItem(AUTO_KEY) || 0);
    } catch {
      /* no storage: show the note */
      last = Date.now();
    }
    if (Date.now() - last > 60000) return reload();
    showNote(detail);
  }

  var early = "";
  window.addEventListener("error", function (e) {
    if (booted()) return;
    // A script or style that failed to load (the target is the element), or an error before the app drew.
    var t = e && e.target;
    early = t && t !== window && (t.src || t.href) ? "load failed: " + (t.src || t.href) : (e && e.message) || early;
  }, true);
  setTimeout(function () {
    giveUp(early);
  }, WAIT_MS);
})();
