//! What goes to the model with a message besides its words: the files it attaches (conversations.ts `send`).

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::agent::api::Image;
use crate::attachment_read::{all_within, read_attachments, DocumentReader, MediaReader, MediaText};

/// The text and pictures added to a message.
#[derive(Debug, Default, PartialEq)]
pub struct Added {
    /// Goes after the message, under a rule.
    pub context: Option<String>,
    /// The pictures.
    pub images: Vec<Image>,
}

/// Reads what a message attaches.
pub trait Attachments: Send + Sync {
    /// For a message of a chat in `folder`. `None`: it cannot all be read here as the app reads it, so the message is
    /// the app's.
    fn read(&self, text: &str, folder: Option<&str>) -> Option<Added>;
}

/// [`Attachments`] of files inside the chat's folder. Recordings, and documents the reader cannot read, are the app's.
pub struct FolderAttachments(pub Box<dyn DocumentReader + Send + Sync>);

/// Notes that a document or a recording could not be read.
struct Noting<'a>(&'a dyn DocumentReader, AtomicBool);

impl DocumentReader for Noting<'_> {
    fn pages(&self, data: &[u8], name: &str) -> Result<Vec<String>, String> {
        self.0.pages(data, name).inspect_err(|_| self.1.store(true, Ordering::Relaxed))
    }
}

impl MediaReader for Noting<'_> {
    fn read(&self, _: &Path) -> Result<MediaText, String> {
        self.1.store(true, Ordering::Relaxed);
        Err("no reader".to_string())
    }
}

impl Attachments for FolderAttachments {
    fn read(&self, text: &str, folder: Option<&str>) -> Option<Added> {
        let folder = folder.filter(|f| !f.is_empty()).map(Path::new);
        if !all_within(text, folder) {
            return None;
        }
        let roots: Vec<_> = folder.map(Path::to_path_buf).into_iter().collect();
        let noting = Noting(self.0.as_ref(), AtomicBool::new(false));
        let read = read_attachments(text, &roots, &noting, Some(&noting)).ok()?;
        let images = read.images.into_iter().map(|i| Image { mime_type: i.mime_type.to_string(), data: i.data }).collect();
        (!noting.1.load(Ordering::Relaxed)).then_some(Added { context: read.context, images })
    }
}

/// No reader for documents: a message with one is the app's.
pub struct NoDocuments;

impl DocumentReader for NoDocuments {
    fn pages(&self, _: &[u8], _: &str) -> Result<Vec<String>, String> {
        Err("no reader".to_string())
    }
}
