// @nimi-authority: rule.nimi.runtime.local-compute.desktop-selected-file-import
use std::{
    fs::{self, Metadata, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

use prost::Message;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tonic::transport::Channel;

use crate::{
    desktop_unary::DesktopFirstPartyProfile,
    first_party_product::{DesktopFirstPartyProductError, DesktopFirstPartyProductUnaryResponse},
    generated::{
        import_selected_model_file_request::{Frame, Header},
        ImportSelectedModelFileRequest,
    },
};

const CHUNK_BYTES: usize = 1 << 20;

fn unreadable() -> DesktopFirstPartyProductError {
    DesktopFirstPartyProductError::new("model-import-source-unreadable", false)
}

fn same_source(a: &Metadata, b: &Metadata) -> bool {
    a.is_file()
        && b.is_file()
        && (
            a.dev(),
            a.ino(),
            a.len(),
            a.mtime(),
            a.mtime_nsec(),
            a.ctime(),
            a.ctime_nsec(),
        ) == (
            b.dev(),
            b.ino(),
            b.len(),
            b.mtime(),
            b.mtime_nsec(),
            b.ctime(),
            b.ctime_nsec(),
        )
}

/// Resolves a user-explicitly-selected path to a canonical regular file.
/// Explicitly selected symlinks (for example HuggingFace `snapshots/` links)
/// are resolved and verified to target a regular readable file; dangling links,
/// directories, and special files are rejected.
fn resolve_selection_target(path: &Path) -> Result<(PathBuf, Metadata), DesktopFirstPartyProductError> {
    let selected = fs::symlink_metadata(path).map_err(|_| unreadable())?;
    let resolved_path = if selected.file_type().is_symlink() {
        fs::canonicalize(path).map_err(|_| unreadable())?
    } else if selected.is_file() {
        path.to_path_buf()
    } else {
        return Err(unreadable());
    };
    let target = fs::symlink_metadata(&resolved_path).map_err(|_| unreadable())?;
    if !target.is_file() {
        return Err(unreadable());
    }
    Ok((resolved_path, target))
}

fn read_selection(
    path: &Path,
    sender: mpsc::Sender<ImportSelectedModelFileRequest>,
) -> Result<(), DesktopFirstPartyProductError> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|_| path.is_absolute())
        .ok_or_else(unreadable)?;
    let (resolved_path, target_meta) = resolve_selection_target(path)?;
    let mut input = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&resolved_path)
        .map_err(|_| unreadable())?;
    let opened = input.metadata().map_err(|_| unreadable())?;
    if !same_source(&target_meta, &opened) {
        return Err(unreadable());
    }
    let send = |frame| {
        sender
            .blocking_send(ImportSelectedModelFileRequest { frame: Some(frame) })
            .map_err(|_| DesktopFirstPartyProductError::new("model-import-stream-closed", false))
    };
    send(Frame::Header(Header {
        file_name: name.to_owned(),
        size_bytes: i64::try_from(opened.len()).map_err(|_| unreadable())?,
    }))?;
    let mut remaining = opened.len();
    while remaining > 0 {
        let mut chunk = vec![0; remaining.min(CHUNK_BYTES as u64) as usize];
        input.read_exact(&mut chunk).map_err(|_| unreadable())?;
        remaining -= chunk.len() as u64;
        send(Frame::Data(chunk))?;
    }
    let current_opened = input.metadata().map_err(|_| unreadable())?;
    let (_, current_target) = resolve_selection_target(path).map_err(|_| {
        DesktopFirstPartyProductError::new("model-import-source-changed", false)
    })?;
    if !same_source(&opened, &current_opened) || !same_source(&opened, &current_target) {
        return Err(DesktopFirstPartyProductError::new(
            "model-import-source-changed",
            false,
        ));
    }
    send(Frame::Seal(true))
}

pub(crate) async fn import(
    channel: Channel,
    path: PathBuf,
) -> Result<DesktopFirstPartyProductUnaryResponse, DesktopFirstPartyProductError> {
    let (sender, receiver) = mpsc::channel(1);
    let reader = tokio::task::spawn_blocking(move || read_selection(&path, sender));
    let mut request = tonic::Request::new(ReceiverStream::new(receiver));
    request.metadata_mut().insert(
        "x-nimi-protected-first-party-profile",
        tonic::metadata::MetadataValue::from_static(DesktopFirstPartyProfile::Machine.marker()),
    );
    request.metadata_mut().insert(
        "x-nimi-app-id",
        tonic::metadata::MetadataValue::from_static("nimi.desktop"),
    );
    let response = crate::grpc_limits::runtime_local_client(channel)
        .import_selected_model_file(request)
        .await;
    let read_result = reader.await.map_err(|_| unreadable())?;
    if let Err(error) = read_result {
        if error.reason_code() != "model-import-stream-closed" {
            return Err(error);
        }
    }
    let response = response.map_err(|status| {
        if status.code() == tonic::Code::ResourceExhausted
            && status.message() == "model storage is full"
        {
            DesktopFirstPartyProductError::new("model-import-storage-full", false)
        } else {
            crate::desktop_client_stream::map_first_party_status(status)
        }
    })?;
    Ok(DesktopFirstPartyProductUnaryResponse {
        response_bytes: response.into_inner().encode_to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_dir(prefix: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn selection_is_bounded_and_replacement_is_never_sealed() {
        let directory = unique_test_dir("nimi-selected-file");
        let selected = directory.join("selected.gguf");
        fs::write(&selected, vec![1; 3 * CHUNK_BYTES]).unwrap();

        let (sender, mut receiver) = mpsc::channel(1);
        let path = selected.clone();
        let writer = std::thread::spawn(move || read_selection(&path, sender));
        assert!(matches!(
            receiver.blocking_recv().unwrap().frame,
            Some(Frame::Header(_))
        ));
        fs::rename(&selected, directory.join("original.gguf")).unwrap();
        fs::write(&selected, b"replacement").unwrap();
        while let Some(message) = receiver.blocking_recv() {
            assert!(
                matches!(message.frame, Some(Frame::Data(ref data)) if data.len() <= CHUNK_BYTES)
            );
        }
        assert_eq!(
            writer.join().unwrap().unwrap_err().reason_code(),
            "model-import-source-changed"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn explicitly_selected_symlink_resolves_regular_target_and_preserves_basename() {
        let directory = unique_test_dir("nimi-selected-symlink");
        // Mimic HuggingFace cache layout: snapshots/<rev>/model.gguf -> ../../blobs/<sha>
        let blobs = directory.join("blobs");
        let snapshot = directory.join("snapshots").join("rev1");
        fs::create_dir_all(&blobs).unwrap();
        fs::create_dir_all(&snapshot).unwrap();
        let blob_path = blobs.join("sha256-deadbeef");
        let payload = vec![42u8; 2 * CHUNK_BYTES + 123];
        fs::write(&blob_path, &payload).unwrap();
        let link_path = snapshot.join("Qwen3-8B-Q4_K_M.gguf");
        symlink(Path::new("../../blobs/sha256-deadbeef"), &link_path).unwrap();

        let (sender, mut receiver) = mpsc::channel(2);
        let link_for_thread = link_path.clone();
        let writer = std::thread::spawn(move || read_selection(&link_for_thread, sender));

        let header = receiver.blocking_recv().unwrap().frame;
        match header {
            Some(Frame::Header(header)) => {
                assert_eq!(header.file_name, "Qwen3-8B-Q4_K_M.gguf");
                assert_eq!(header.size_bytes, payload.len() as i64);
            }
            other => panic!("expected Header frame, got {other:?}"),
        }
        let mut received = Vec::new();
        let mut sealed = false;
        while let Some(message) = receiver.blocking_recv() {
            match message.frame {
                Some(Frame::Data(chunk)) => {
                    assert!(chunk.len() <= CHUNK_BYTES);
                    received.extend_from_slice(&chunk);
                }
                Some(Frame::Seal(true)) => {
                    sealed = true;
                }
                other => panic!("unexpected frame: {other:?}"),
            }
        }
        writer.join().unwrap().unwrap();
        assert!(sealed);
        assert_eq!(received, payload);

        // Dangling symlink and directory symlink must still be rejected.
        let dangling = snapshot.join("dangling.gguf");
        symlink(Path::new("../../blobs/missing"), &dangling).unwrap();
        let (sender, _receiver) = mpsc::channel(1);
        assert_eq!(
            read_selection(&dangling, sender).unwrap_err().reason_code(),
            "model-import-source-unreadable"
        );

        let dir_link = snapshot.join("dir-link.gguf");
        symlink(&blobs, &dir_link).unwrap();
        let (sender, _receiver) = mpsc::channel(1);
        assert_eq!(
            read_selection(&dir_link, sender).unwrap_err().reason_code(),
            "model-import-source-unreadable"
        );

        // Retargeting a symlink mid-stream must never seal.
        let other_blob = blobs.join("sha256-other");
        fs::write(&other_blob, b"other").unwrap();
        let (sender, mut receiver) = mpsc::channel(1);
        let retarget_link = link_path.clone();
        let writer = std::thread::spawn(move || read_selection(&retarget_link, sender));
        assert!(matches!(
            receiver.blocking_recv().unwrap().frame,
            Some(Frame::Header(_))
        ));
        fs::remove_file(&link_path).unwrap();
        symlink(&other_blob, &link_path).unwrap();
        while let Some(message) = receiver.blocking_recv() {
            assert!(
                matches!(message.frame, Some(Frame::Data(ref data)) if data.len() <= CHUNK_BYTES)
            );
        }
        assert_eq!(
            writer.join().unwrap().unwrap_err().reason_code(),
            "model-import-source-changed"
        );

        fs::remove_dir_all(directory).unwrap();
    }
}
