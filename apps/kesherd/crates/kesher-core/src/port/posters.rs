//! A recommendation's poster (K96, `GET /api/stremio/poster/:id` of routes/stremio.ts; change both sides together). The
//! app keeps the picks, finds the poster's address by the id and sends it with the request, so no file is read here.
//! Only the three poster hosts are asked, over `net::https`, and no redirect is followed.

use std::time::Duration;

use crate::api::{Request, Response};
use crate::net::https::{Https, Limits};

use super::civitai::picture;
use super::{header_text, Route};

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/stremio/poster/:id", handle: |req, _| poster(req, Https::system().ok()).unwrap_or_else(Response::declined) }];

/// The header the app names the pick's poster in.
const POSTER_HEADER: &str = "x-kesher-poster";
const HOSTS: [&str; 3] = ["https://images.metahub.space/", "https://m.media-amazon.com/", "https://image.tmdb.org/"];

fn poster(req: &Request<'_>, https: Option<&Https>) -> Option<Response> {
    let url = header_text(req.head, POSTER_HEADER).filter(|u| HOSTS.iter().any(|h| u.starts_with(h)))?;
    let limits = Limits { timeout: Duration::from_secs(15), max: 2 * 1024 * 1024, redirects: 0 };
    picture(https?, &url, &[], limits, &["image/jpeg", "image/png", "image/webp"])
}

#[cfg(test)]
mod tests {
    use super::super::civitai::test_head;
    use super::*;
    use crate::net::https::testing::{answer, serve};

    #[test]
    fn only_the_poster_hosts_are_asked_and_no_redirect_is_followed() {
        let jpeg = answer("200 OK", "Content-Type: image/jpeg\r\n", b"JPG");
        let server = serve(&["image.tmdb.org"], vec![jpeg, answer("302 Found", "Location: https://image.tmdb.org/b\r\n", b"")]);
        let https = server.client();
        let ask = |header: &str| {
            let head = test_head("/api/stremio/poster/tt1", header);
            poster(&Request { head: &head, params: Vec::new(), body: Vec::new() }, Some(&https))
        };
        assert_eq!(ask("x-kesher-poster: https%3A%2F%2Fimage.tmdb.org%2Fa").unwrap().bytes.as_deref(), Some(&("image/jpeg", b"JPG".to_vec())));
        assert!(ask("x-kesher-poster: https%3A%2F%2Fimage.tmdb.org%2Fa").is_none(), "a redirect");
        for bad in ["", "x-kesher-poster: https%3A%2F%2Fevil.example%2Fa", "x-kesher-poster: file%3A%2F%2F%2Fetc%2Fpasswd"] {
            assert!(ask(bad).is_none(), "{bad}");
        }
        assert_eq!(server.seen.lock().unwrap().len(), 2);
    }
}
