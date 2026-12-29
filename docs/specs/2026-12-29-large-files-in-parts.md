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
   it carries in 2 s, but at least one. It takes that from how long the last part took. One part alone takes as long over a
   long way as on a slow line, so after one that took up to 2 s it tries two.
2. What a person opened goes before what the app reads again by itself, and of that the file opened last. Opened again while
   it loads, a file goes on where it was.
3. A smaller file, any other kind of file and a file on this computer open exactly as before.
4. All parts are from one version of the file. When it changes on the way, loses its access, or a part fails or comes short, it
   is read whole, as before, until one such read has come. An image that is written again and again would never come in parts.
   Reading it whole also gives the reason when it can't be read.
5. A closed tab ends the load of a file a person opened, also before its first part. A newer picture of an open file goes on
   while another agent is shown: the machine counts it as read and won't tell of it again.
6. A lost connection ends it. On the next one the app asks again, once the list of agents has come, as that says whether the
   machine serves parts. It waits 2 s at most for that.
7. The 30 s after which a read has failed start again with every part.

## 3. Contract

- `state.fileParts`: how many parts the machine serves at once. The app never asks for more than 8, and never for parts from a
  machine without it.
- `readFile.parts: true`: the app can take parts. A machine without `fileParts` refuses a message with a field it doesn't know.
- `fileContent.first`: version, size and first 180 KB. `readFileChunk` brings the rest, and checks access and version for
  each part.
- **Who may only look** (`files.read` without `files.write`) gets from `readFileChunk` only what opening the file would show
  them whole: an image up to 25 MB or a PDF up to 50 MB. Everything else still needs `files.write`, so downloads stay as they were.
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

At 150 KB/s a click took 1.6 to 1.7 s. On a fast line with a trip of 1.2 s, the 24 MB image took 32 s in parts and 59 s whole,
and a click 1.2 to 1.8 s. With one part at a time it was not there after 100 s.

**Why 4 MB.** Parts cost a file about a trip, and a click waits at most as long as the whole file takes. Below 4 MB that is
less than a second.

**The extra time.** One trip is the answer that starts it. The rest, up to 0.7 s for 24 MB, is not explained. It is not the
reading: without a network, whole and in parts take the same 0.2 s. It is not the number at once: 12 and 16 gave the same
times, and a click then waited 0.3 to 0.6 s.

## 5. Known limits

- On a trip of more than 2 s the app asks for one part at a time, so a large file is slow there.
- A newer picture of an open file goes on loading also when its tab is really closed: the app can't tell that from another
  agent being shown.
- While a file that changed on the way is read whole, a click waits for all of it, as before.
