//! `POST /store/knowledge-search` (K53) over loopback: the ranked passages, and what is left to the app. The comparison
//! with the TypeScript itself is packages/core/src/kesherd-knowledge.test.ts.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn post(at: SocketAddr, data: &std::path::Path, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let data = data.display().to_string().replace('%', "%25").replace(' ', "%20");
    let request = format!("POST /store/knowledge-search HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {data}\r\nContent-Length: {}\r\n\r\n{body}", body.len());
    s.write_all(request.as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

#[test]
fn the_knowledge_search_ranks_passages_and_declines() {
    let dir = std::env::temp_dir().join(format!("kesher-port-knowledge-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let folder = dir.join("knowledge");
    std::fs::create_dir_all(&folder).unwrap();
    let line = r#"{"k":"a.md","mtime":1,"size":2,"passages":[{"source":"a.md","page":1,"text":"the dragon sleeps"},{"source":"a.md","page":2,"text":"nothing here"}]}"#;
    std::fs::write(folder.join("base.1.idx"), format!("{line}\n")).unwrap();
    std::fs::write(folder.join("base.man.json"), format!(r#"{{"v":2,"gen":1,"files":[["a.md",1,2,2,0,0,{}]]}}"#, line.len())).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let ask = |query: &str, generation: u32| post(at, &dir, &format!(r#"{{"q":"{query}","limit":8,"bases":[{{"id":"none","gen":0,"files":0}},{{"id":"base","gen":{generation},"files":1}}]}}"#));

    let (code, body) = ask("Dragon", 1);
    assert_eq!(code, 200, "{body}");
    assert!(body.starts_with(r#"{"hits":[{"base":1,"source":"a.md","page":1,"text":"the dragon sleeps","score":0."#), "{body}");
    assert_eq!(body.matches("\"source\"").count(), 1, "{body}");
    assert_eq!(ask("unicorn", 1), (200, r#"{"hits":[]}"#.to_string()));
    // The app holds another generation of the index than the manifest says.
    assert_eq!(ask("dragon", 2).0, 503);
    assert_eq!(post(at, &dir, r#"{"q":"x","limit":8,"bases":[{"id":"../x","gen":1,"files":1}]}"#).0, 503);

    let _ = std::fs::remove_dir_all(&dir);
}
