//! K133: the node list is asked of the running ComfyUI as the app asks it, and only of this computer.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

use kesher_core::engines::comfy_flows::object_info;

#[test]
fn the_node_list_is_asked_of_the_fake_server() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
            head.push(byte[0]);
        }
        let body = r#"{"KSampler":{"input":{"required":{}}}}"#;
        write!(stream, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).unwrap();
        String::from_utf8(head).unwrap().lines().next().unwrap().to_string()
    });
    let nodes = object_info(&format!("http://127.0.0.1:{port}")).unwrap();
    assert!(nodes.get("KSampler").is_some());
    assert_eq!(server.join().unwrap(), "GET /object_info HTTP/1.1");
    assert!(object_info("http://example.com").is_err());
}
