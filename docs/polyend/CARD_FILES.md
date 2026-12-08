# Browsing the Tracker's card for samples (protocol 1.7)

The Sample Loader on the Tracker can show two places: the app's sample library on the computer, and the files on
the Tracker's own SD card. A sample chosen on the card is copied to the computer over the link and loaded like any
other sample. Nothing on the card is changed.

This part of the link knows nothing about how the stock firmware stores projects: it lists folders and reads files.

## 1. Capability

`HELLO_ACK.caps` bit `CARD_FILES` = 128. The host offers the card view only to a device that sets it.

## 2. Messages

| id | name | dir | fields |
|---|---|---|---|
| 127 | `CARD_DIR_REQ` | h2d | `req:u16, start:u16, path:str` |
| 128 | `CARD_DIR` | d2h | `req:u16, start:u16, total:u16, status:u8, entries:CardEntry[]` |
| 129 | `CARD_READ` | h2d | `req:u16, offset:u32, path:str` |
| 130 | `CARD_DATA` | d2h | `req:u16, offset:u32, total:u32, status:u8, data:bytes` |

`CardEntry`: `flags:u8, size:u32, name:str`. `flags` bit 0 `DIR`.

- `path` is absolute on the card, `/` separated, `/` is the root, at most 200 characters. Only printable ASCII
  (the protocol's `str`).
- `path` rules: absolute, at most 200 printable ASCII characters, no empty, `.` or `..` part, no trailing slash
  (the root is `/`). Anything else is answered `NOT_FOUND`.
- `CARD_DIR`: the entries of the folder `path`, folders first, then files, each group sorted by name without
  regard to case. At most `limits.maxListItemsPerMessage` (24) entries per message. The host asks on from
  `start` + the entries it received until it has `total`: a request that continues where the last answer ended is
  cheap for the device, any other `start` costs it a pass per earlier page and may bring fewer than 24 entries.
  Hidden entries (names starting with `.`), entries whose name has a character outside printable ASCII or is longer
  than 60 characters are left out. Files of every type are listed; the host decides which it shows. `size` is the
  file size in bytes, 0 for a folder.
- `CARD_READ` asks for one slice of the file `path`; the device answers with exactly one `CARD_DATA` that echoes
  `req` and `offset`. `total` is the file size. `data` holds at most `limits.importChunk` (1024) bytes from
  `offset`. The host reads from offset 0 upwards with four requests in flight; eight may wait on the device, a
  ninth is dropped without an answer. An empty file reads `OK` with no data.
- `status` (`CardStatus`, both answers): 0 `OK`, 1 `NO_CARD`, 2 `NOT_FOUND`, 3 `WRONG_KIND` (a file where a folder
  was asked for, or a folder where a file was), 4 `READ_ERROR`, 5 `BAD_OFFSET` (at or past the end of a file that
  is not empty), 6 `BUSY`.
- One path at a time: while requests for a path wait, a request for another path (a listing or a read) is answered
  `BUSY` at once. `BUSY` is also the answer during a firmware transfer, while a project is being opened and while
  project reads wait. The host does its card work one piece at a time and asks a `BUSY` request again after a
  short pause.
- The device keeps the file of the last `CARD_READ` open between requests, so reading a file in order costs one
  open. A new session (`HELLO`) forgets the open file.
- Measured on a real Tracker for project samples: about 0.5 MB per second.

## 3. In the app

- Commands (`st-host`, area `polyend`): `polyend.cardList` `{path?}` → `{path, entries: [{name, dir, size}]}`;
  `polyend.cardFetch` `{path}` → `{path: <local file>, bytes, cached}`; `polyend.cardCancel` `{}` →
  `{cancelled}`. A fetch copies the file to `<support>/Polyend Card/<path on the card>` through a temporary name
  and reports `polyend.cardProgress` `{path, state, done, total}`. The folder is a cache: the first slice says the
  file's size, and a copy already there with that size is not read again. A cancelled or failed fetch leaves
  nothing. One fetch runs at a time; a new `polyend.cardFetch` or `polyend.cardList` cancels the one that runs
  (the user has moved on), and waits for it to end before it asks the device.
  The first slice of a file is asked for alone; further slices go in flight once it is answered. When card work or a project import ends, however it ends (done, a cache hit, cancelled, failed, replaced by a newer request), the host sends nothing more of the card or project kind until every request of that work was answered or given up (at most the time one answer may take). So the two never overlap on the wire, and the device is never left with requests of one job while the next starts.
- The Tracker's Sample Loader page: the **Source** option, which already chooses between Samples, NKS, Plug-ins
  and Kits, has a fifth value, **Card**, for a device that sets the capability. No button, list or key changes.
  In the Card view the list shows the card's folders and its audio files (`.wav`, `.aif`, `.aiff`, `.flac`,
  `.mp3`, `.ogg`, `.m4a`; the stock instrument and project files are not shown) with the size on the right.
  Preview and Add fetch the file first (progress on the device for a file of 200 KB or more), then work as for a
  library sample. The loaded instrument refers to the local copy. Auto-preview waits 450 ms on a card file,
  cancels its copy when the selection moves on, and does not copy files over 3 MB (Preview does).
- The app's own Browser view does not show the card. That view is a search over the indexed library (roots,
  packs, facets), with no folder listing a card folder would fit into; adding one is a redesign of its source
  model, which this change does not make.
