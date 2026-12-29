//! Reading a log file from a byte offset. The file is opened read-only with full sharing
//! (read/write/delete) so the EVE client is never blocked, and read to EOF regardless of
//! what the directory listing claims — on Windows the listed size of a file EVE holds open
//! can stay stale. Only complete lines are returned: a trailing partial line is left for
//! the next read, which starts at its first byte.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    /// Byte offset of the line's first byte in the file.
    pub offset: u64,
    /// Byte offset just past its line ending: where the next line starts.
    pub end: u64,
    /// The line without its line ending (and without a leading BOM).
    pub text: String,
}

pub fn open_shared(path: &Path) -> io::Result<File> {
    let mut o = OpenOptions::new();
    o.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 1;
        const FILE_SHARE_WRITE: u32 = 2;
        const FILE_SHARE_DELETE: u32 = 4;
        o.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE);
    }
    o.open(path)
}

/// Read complete lines in `[from, from + max_bytes)` (a line straddling the end is not
/// returned). Returns the lines and the offset just past the last complete line.
pub fn read_lines(path: &Path, from: u64, max_bytes: usize) -> io::Result<(Vec<Line>, u64)> {
    let mut f = open_shared(path)?;
    f.seek(SeekFrom::Start(from))?;
    let mut buf = Vec::with_capacity(64 * 1024);
    f.take(max_bytes as u64).read_to_end(&mut buf)?;
    let Some(last_nl) = buf.iter().rposition(|b| *b == b'\n') else { return Ok((vec![], from)) };
    let mut lines = Vec::new();
    let mut start = 0usize;
    for (i, b) in buf[..=last_nl].iter().enumerate() {
        if *b != b'\n' { continue; }
        let mut slice = &buf[start..i];
        if slice.last() == Some(&b'\r') { slice = &slice[..slice.len() - 1]; }
        let off = from + start as u64;
        if off == 0 && slice.starts_with(&[0xEF, 0xBB, 0xBF]) { slice = &slice[3..]; }
        lines.push(Line { offset: off, end: from + i as u64 + 1, text: String::from_utf8_lossy(slice).into_owned() });
        start = i + 1;
    }
    Ok((lines, from + last_nl as u64 + 1))
}

/// The Chatlogs folder is never opened — refuse any path that goes through it.
pub fn is_forbidden(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::Normal(s) if s.to_string_lossy().eq_ignore_ascii_case("Chatlogs")))
}

/// `<Documents>\EVE\logs\Gamelogs`. `dirs` resolves Documents through the Windows known
/// folder API (SHGetKnownFolderPath), so a OneDrive-relocated folder is found.
pub fn default_gamelogs_dir() -> Option<PathBuf> {
    dirs::document_dir().map(|d| d.join("EVE").join("logs").join("Gamelogs"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn complete_lines_only_with_offsets() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.txt");
        std::fs::write(&p, b"\xEF\xBB\xBFhead\r\nline two\r\npartial").unwrap();
        let (l, next) = read_lines(&p, 0, 1 << 20).unwrap();
        assert_eq!(l, vec![Line { offset: 0, end: 9, text: "head".into() }, Line { offset: 9, end: 19, text: "line two".into() }]);
        assert_eq!(next, 19);
        let mut f = OpenOptions::new().append(true).open(&p).unwrap();
        f.write_all(b" now complete\n").unwrap();
        let (l, next2) = read_lines(&p, next, 1 << 20).unwrap();
        assert_eq!(l, vec![Line { offset: 19, end: 40, text: "partial now complete".into() }]);
        assert_eq!(next2, std::fs::metadata(&p).unwrap().len());
        assert_eq!(read_lines(&p, next2, 1 << 20).unwrap(), (vec![], next2));
    }

    #[test]
    fn budget_never_splits_a_line() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.txt");
        std::fs::write(&p, b"aaaa\nbbbb\ncccc\n").unwrap();
        let (l, next) = read_lines(&p, 0, 7).unwrap();
        assert_eq!((l.len(), next), (1, 5));
    }

    #[test]
    fn reading_does_not_block_the_writer() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.txt");
        let mut w = File::create(&p).unwrap();
        w.write_all(b"one\n").unwrap();
        let _reader = open_shared(&p).unwrap();
        w.write_all(b"two\n").unwrap();          // still writable while we hold it open
        std::fs::rename(&p, dir.path().join("b.txt")).unwrap();   // and even renamable
    }

    #[test]
    fn chatlogs_forbidden() {
        assert!(is_forbidden(Path::new(r"C:\Users\x\Documents\EVE\logs\Chatlogs\Local.txt")));
        assert!(is_forbidden(Path::new(r"C:\Users\x\Documents\EVE\logs\chatlogs")));
        assert!(!is_forbidden(Path::new(r"C:\Users\x\Documents\EVE\logs\Gamelogs\a.txt")));
    }
}
