---
status: active
date: 2026-12-29
---

# Feature Spec: A large image doesn't hold up the next click

**Tier:** LITE   **Feature type:** Remote files (no new controls)

## 1. Problem

Files from one machine share a channel, and a channel keeps its order. A file clicked while a 25 MB image from another
machine was on its way waited for all of it: 2.1 s on a 20 ms trip, 3.9 s on a 200 ms trip.

**Not goals:** pictures inside a Markdown page (`md:image`), which still come whole. Showing how much of a file has come.

## 2. Behavior

1. An image or PDF of 4 MB or more from another machine comes in parts of 180 KB, at most 8 on their way for all open files
   of a window together. Nothing passes a part that is on the line already, so on a slow line the app asks for only as many as
   it carries in 2 s, but at least one. It takes that from how long the last part took.
2. Of two such files, the one opened last goes first. Opened again while it loads, a file goes on where it was.
3. A smaller file, any other kind of file and a file on this computer open exactly as before.
4. All parts are from one version of the file. When it changes on the way, loses its access, or a part fails or comes short,
   the file is read whole, as before. That also gives the reason when it can't be read.
5. A closed tab ends it. So does a lost connection; on the next one the app asks for the file again.
6. The 30 s after which a read has failed start again with every part.

## 3. Contract

- `state.fileParts`: how many parts the machine serves at once. A machine without it is never asked for parts.
- `readFile.parts: true`: the app can take parts. A machine without `fileParts` refuses a message with a field it doesn't know.
- `fileContent.first`: version, size and first 180 KB. `readFileChunk` brings the rest, and checks access and version for
  each part.
- The app takes a size only up to the limit for a PDF, 50 MB: another machine says it, and it decides how much room is made.

Tried with 0.83.0, 0.84.0 and 0.85.2, as the machine and as the app: files open whole, as before.

## 4. Measured

Milliseconds, middle value, through a relay in one test process with the trip added. Whole and in parts took turns.

| File | Trip | File whole | File in parts | Click whole | Click in parts |
|---|---|---|---|---|---|
| 2 MB | 20 | 302 | 396 | | |
| 2 MB | 200 | 646 | 912 | | |
| 4 MB | 20 | 562 | 697 | | |
| 4 MB | 100 | 668 | 887 | | |
| 4 MB | 200 | 958 | 1300 | | |
| 24 MB | 20 | 3061 | 3722 | 2089 | 209 |
| 24 MB | 100 | 3228 | 3821 | 2337 | 208 |
| 24 MB | 200 | 4645 | 4929 | 3858 | 262 |

On a line of 100 KB/s with a 4 MB image on its way, a click took 2.9 s. With the image whole it had no answer after 90 s. With
always 8 parts at once it took 26 s, which is why the number follows the line.

**Why 4 MB.** Parts cost a file about a trip, and a click waits at most as long as the whole file takes. Below 4 MB that is
less than a second.

**The extra time.** One trip is the answer that starts it. The rest, up to 0.7 s for 24 MB, is not explained. It is not the
reading: without a network, whole and in parts take the same 0.2 s. It is not the number at once: 12 and 16 gave the same
times, and a click then waited 0.3 to 0.6 s.
