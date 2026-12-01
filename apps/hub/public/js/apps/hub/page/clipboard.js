/**
 * Copy for the hub page. `navigator.clipboard` can be missing or refused (not a
 * secure context, a frame without clipboard-write, an Android WebView), so we try it
 * first, then a hidden textarea + `execCommand("copy")`; when both fail, a prompt shows
 * the text pre-selected so it can be copied by hand.
 */
/**
 * @param text - The text to copy.
 * @returns True only when the text really reached the clipboard (false after the manual prompt).
 */
export async function copyText(text) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    }
    catch {
        /* fall through */
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
    document.body.appendChild(area);
    try {
        area.focus();
        area.select();
        area.setSelectionRange(0, text.length);
        if (document.execCommand("copy"))
            return true;
    }
    catch {
        /* fall through */
    }
    finally {
        area.remove();
    }
    window.prompt("Copy / העתק:", text);
    return false;
}
