---
kind: article
order: 1
title: How Bloop Works
description: How a phone pairs with a shared screen, what the screen is given, and how a session ends.
published: 2026-11-25
:::preview
---

Bloop lets a lecturer put a file on a shared PC without logging in to their own account there. This article follows one session from the first scan to the last link, and says what the room PC holds at each step.
:::
:::open
datePending: true
---

Bloop lets a presenter put their own files on a shared PC without logging in to anything on it. This article follows one session from the first scan to the last link, and says what the room PC holds at each step.
:::

## The Problem It Solves {#problem}

A room PC is used by many people in a day. Logging in to your own account there leaves traces: a cached log-in, recent file names, a downloaded copy. Plugging in a USB stick moves the risk to the stick. Either way the presenter makes a trade between convenience and leaving something behind.

Bloop moves the choosing to the presenter's phone. The PC shows a web page, and the phone decides what the page may show. The PC never holds the presenter's account.

:::preview
## Four Steps {#steps}

1. **Scan.** The room PC opens Bloop's Screen page, which shows a QR code and a short typed code. A code works once: it is shown for {{code.ttl}} and stays good a little longer. The phone scans it, or the presenter types it, and the Screen says Connected.
2. **Present.** The presenter chooses the files to show and taps Open on Screen. Nothing is typed on the PC.
3. **Show.** Bloop's server gives the Screen one short-lived link for each approved file. The Screen opens it; on a PC with PowerPoint installed, a deck opens in PowerPoint, read-only.
4. **End.** The presenter ends the session from the phone, or someone ends it at the Screen, or it ends by itself. Every link stops working at that moment.

## What the Screen Gets {#gets}

The Screen gets the files you approve, each as a link, and nothing else. It never gets your account, your other files, or any way to list them. It cannot approve anything: only the phone that first claimed the code can.

A link is made for one file in one session. It dies {{link.firstFetch}} after it is made if nobody uses it, and {{link.window}} after its first use, and it allows at most {{link.maxFetches}} fetches. A link that shows a picture or a text, or plays a video, inside the page lasts as long as the session at most, under its own rate limit. Bloop stores only a hash of each link, so a copy of its records cannot be turned back into a working link.

## The Right Screen {#match}

The first phone to claim a code locks the pairing, so a code photographed from the back of the room is already used by the time anyone tries it. The Screen says Connected as soon as a phone connects, before anything is shown. [The Threat Model for IT Teams](/articles/threat-model-for-it-teams) says exactly what it does and does not defend.

## Guest Files {#guest}

A presenter who is not logged in can send a file straight from the phone as a Guest File, such as a PDF, a photo or a video (MP4 or MOV). A PowerPoint deck or a document can be sent too, when Bloop can convert it. The phone can also send web links and sort what it sends into folders.

- Each file is checked by its bytes, not its name. A deck with macros, ActiveX or embedded programs is refused.
- A photo is re-encoded on the phone before it leaves, which removes its location and other metadata. A video has its location fields cleared on the phone.
- A Guest File opens when the phone that sent it taps Open on Screen. Nobody at the Screen has to approve it first.
- A code connects one phone only and leaves the Screen once used. Anyone at the Screen can turn a phone away with Back before it opens files, take its files off with End after that, and report them. While a file fills the Screen, Stop Presenting near the top leads back to the Screen's page, where the file stays until End, with End and Report beside it.
- The phone that sent the file controls it and, except in the Demo, can save it. It opens nothing else.
- Bloop deletes the file when the session ends, or when its phone is disconnected before it opens files. If it was reported, a copy can be kept as evidence ([how long](/privacy#retention)).

## How a Session Ends {#ending}

A session stays open while it is used and ends by itself when it is not: [the Security page](/security#how) gives the times. The end is kept on the server, so a forgotten session still ends, and a screen left connected does not keep it open. When it ends, Bloop drops the links, the pairing secrets and any guest file; a copy saved on the phone stays on the phone. [What Stays on the PC](/articles/what-stays-on-the-pc) covers what a web page cannot reach.

## What Works Today {#today}

The Demo, pairing by QR or typed code, controlling the Screen from the phone, and Guest Files (PDF, photos, videos, and PowerPoint when Bloop can convert it), web links and folders are live. The [Security page](/security#status) keeps the one current list.
:::
:::open
## Your Account and Library {#library}

A presenter logs in to Bloop on their own phone or computer, never on the room PC. The number of accounts is limited during early access, and log-in uses a code sent to email or a passkey or, where Log In offers it, a connected Google or Microsoft account.

Files go into the presenter's Library ahead of time, from the phone or a computer, within the limits in [the Terms](/terms#library). Bloop stores them in the EU until the presenter deletes them. A deleted file waits in the Trash, where it can be restored, and an Account left unused gets a warning email before it is deleted. [Data and Retention](/articles/data-and-retention) explains each step.

After an upload, Bloop prepares the file once to show in a browser, so a deck still shows on a PC without PowerPoint. That work runs in the EU, in an isolated machine with no internet access, as [the Security page](/security#files) describes. Bloop shows a deck's speaker notes only on the phone.

## Five Steps {#steps}

1. **Scan.** The room PC opens Bloop's Screen page, which shows a QR code and a short typed code. A code works once: it is shown for {{code.ttl}} and stays good a little longer. The phone scans it, or the presenter types it. A phone that is not logged in can log in and carry on, try the Demo, or send files.
2. **Connect.** The Screen says Connected as soon as a phone connects, before anything is shown.
3. **Present.** The presenter chooses files from the Library and taps Open on Screen. Nothing is typed on the PC.
4. **Show.** Bloop's server gives the Screen one short-lived link for each approved file. A deck opens in PowerPoint, read-only, when the PC has it; otherwise, and for other files, the Screen shows the prepared copy in the browser. A PDF that is not the first file can open in a window of its own: click Open on the Screen, as the phone says.
5. **End.** The presenter ends the session from the phone or from Settings on any device, or someone ends it at the Screen, or it ends by itself. Every link stops working at that moment.

## What the Screen Gets {#gets}

The Screen gets the files you approve, each as a link, and nothing else. It never gets your account, your other files, or any way to list them. Bloop sends speaker notes only to your phone, though a .pptx opened on the Screen is your original file and still contains its own notes. The Screen cannot approve anything: only the phone that connected can.

Each link is made for one file in one session, stops working when the session ends, and is stored only as a hash. Every fetch checks the file again, so each new fetch of a file you delete is refused at once. What a Screen has already read can stay on it until the session ends: the open slide, the ones shown before it and up to ten after it, which it reads ahead. End on the Screen takes them off at once. A Screen that has lost its connection can still show these for a few minutes, even after the session has ended. [The Security page](/security#encryption) gives the exact limits.

## The Right Screen {#match}

The first phone to claim a code locks the pairing, so a code photographed from the back of the room is already used by the time anyone tries it. Bloop checks that a phone is logged in before it spends the code.

The Screen says Connected as soon as a phone connects, before anything is shown. [The Threat Model for IT Teams](/articles/threat-model-for-it-teams) says exactly what it does and does not defend.

## Guest Files {#guest}

A phone that is not logged in can still send a file straight to the Screen as a Guest File. It can also send web links and sort what it sends into folders.

- A video must be MP4 or MOV. A PowerPoint deck or a document can be sent when Bloop can convert it.
- Each file is checked by its bytes, not its name. A deck with macros, ActiveX or embedded programs is refused.
- A Guest File opens when the phone that sent it taps Open on Screen. Nobody at the Screen has to approve it first.
- A code connects one phone only and leaves the Screen once used. Anyone at the Screen can turn a phone away with Back before it opens files, take its files off with End after that, and report them. While a file fills the Screen, Stop Presenting near the top leads back to the Screen's page, where the file stays until End, with End and Report beside it.
- The phone that sent the file controls it and, except in the Demo, can save it. It opens nothing else.
- Bloop deletes the file when the session ends, or when its phone is disconnected before it opens files, and two backstops catch any it misses. If it was reported, a copy can be kept as evidence. [The Privacy Notice](/privacy#retention) says how long each can last.

## How a Session Ends {#ending}

A session stays open while it is used and ends by itself when it is not: [the Security page](/security#how) gives the times. The end is kept on the server, so a forgotten session still ends, and a screen left connected does not keep it open. When it ends, Bloop drops the links, the pairing secrets and any Guest File; Library files stay in the Library, and a copy saved on the phone stays on the phone. [What Stays on the PC](/articles/what-stays-on-the-pc) covers what a web page cannot reach.

## What Works Today {#today}

The [Security page](/security#status) keeps the one current list of what is live.
:::
