//! A picture from the web shown in an answer (K79, `GET /api/web/image` of routes/web-image.ts; change both sides
//! together). The app checks the address and sends it normalized; `net::https` checks it again (no address of this
//! computer or a private network) and follows no redirect. Only the fetch is here: no picture is read or changed.

use std::time::Duration;

use crate::api::{Request, Response};
use crate::net::https::{Https, Limits};

use super::civitai::picture;
use super::Route;

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/web/image", handle: |req, _| image(req, Https::system().ok()).unwrap_or_else(Response::declined) }];

const TYPES: [&str; 5] = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];

fn image(req: &Request<'_>, https: Option<&Https>) -> Option<Response> {
    let url = req.query("url").ok()??;
    let limits = Limits { timeout: Duration::from_secs(15), max: 10 * 1024 * 1024, redirects: 0 };
    picture(https?, &url, &[("user-agent", "KesherAI")], limits, &TYPES)
}

#[cfg(test)]
mod tests {
    use super::super::civitai::test_head;
    use super::*;
    use crate::net::https::testing::{answer, serve};

    #[test]
    fn only_a_picture_over_https_is_passed_on_and_no_redirect_is_followed() {
        let png = answer("200 OK", "Content-Type: image/png\r\n", b"PNG");
        let html = answer("200 OK", "Content-Type: text/html\r\n", b"<p>");
        let moved = answer("302 Found", "Location: https://pictures.example/b\r\n", b"");
        let server = serve(&["pictures.example"], vec![png, html, moved]);
        let https = server.client();
        let ask = |url: &str| {
            let head = test_head(&format!("/api/web/image?url={url}"), "");
            image(&Request { head: &head, params: Vec::new(), body: Vec::new() }, Some(&https))
        };
        let good = "https%3A%2F%2Fpictures.example%2Fa";
        assert_eq!(ask(good).unwrap().bytes.as_deref(), Some(&("image/png", b"PNG".to_vec())));
        assert!(ask(good).is_none(), "not a picture");
        assert!(ask(good).is_none(), "a redirect");
        for bad in ["http%3A%2F%2Fpictures.example%2Fa", "https%3A%2F%2F127.0.0.1%2Fa", "file%3A%2F%2F%2Fetc%2Fpasswd", ""] {
            assert!(ask(bad).is_none(), "{bad}");
        }
        assert_eq!(server.seen.lock().unwrap().len(), 3);
    }
}
