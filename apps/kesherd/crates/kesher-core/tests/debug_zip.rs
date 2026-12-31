use kesher_core::builtin_skills::{self, ExtensionTool};

#[test]
fn dump_zip() {
    let tools = vec![ExtensionTool { name: "t".into(), description: "d".into() }];
    let bytes = builtin_skills::build_mcpb("0.6.499", "http://127.0.0.1:7420/mcp", &tools, b"BRIDGE");
    println!("len={}", bytes.len());
    for (i, chunk) in bytes.chunks(16).enumerate() {
        let hex: Vec<String> = chunk.iter().map(|b| format!("{b:02x}")).collect();
        let text: String = chunk.iter().map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '.' }).collect();
        println!("{i:04} {:<48} {text}", hex.join(" "));
    }
    panic!("dump");
}
