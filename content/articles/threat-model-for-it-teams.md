---
kind: article
order: 2
title: Threat Model for IT Teams
description: What could go wrong with Bloop on a shared PC, what stops it, what is accepted, and what is still open.
published: 2026-11-25
---

A threat model is a list of what could go wrong and what is done about it. Bloop's is written down and kept next to its code. This article restates it for the people who decide whether a tool may run in their rooms: it says what is protected, how, and where the protection stops.

## How to Read It {#method}

The model goes seam by seam: logging in, pairing, the file source, opening a file, guest uploads, what stays on the PC, the website, personal data, and a hostile room PC. Each threat has a name such as PAIR-03, what stops it, and its test, if it has one.

A threat is in one of three states:

- **Mitigated:** the design stops it; for most, a named test proves it.
- **Residual:** a defense exists, but some risk is accepted, and the row says which.
- **Open:** it waits on a test on real equipment or on a decision by the owner.

## What Needs Protecting {#assets}

In order of value:

1. The files a presenter approves.
2. The right to put content on a room screen.
3. The record of what was approved, for which Screen and when, and whose Account, if one was used.
4. Guest uploads.
5. Availability.

## Pairing and the Screen {#pairing}

- **Replay and shoulder surfing.** A code works once: it is shown for {{code.ttl}} and stays good a little longer. The first phone to claim it locks the pairing, and the real presenter's phone then says the code was already used. An attacker who wins the race can put their own file on that screen, which is recorded, but cannot read the presenter's files.
- **A fake screen or a sticker over the QR.** A real screen says Connected as soon as a phone connects, before anything is shown, so a presenter who looks at the Screen before tapping Open on Screen can see whether their phone reached it. This does not stop a live relay, or an attacker who controls the screen in front of the victim. The prize is the files the presenter approved, each with a link that dies when the session ends.
- **Guessing a typed code.** A code is 6 characters, about 437 million possibilities. Wrong codes are counted exactly, per 10 minutes: 10 for a logged-in Account, and 60 for one network's phones that are not logged in, so that a few typing mistakes do not shut a whole building out. Claims per minute are limited too.
- **Forged requests.** No ambient authority: the phone's credentials travel in a header from storage a cross-site page cannot read, the request origin must match Bloop's, and a plain form post is refused.
- **Forgetting.** Every session ends by itself when nobody uses it, and without a press on the phone after {{session.max}} at the latest ([the exact times](/security#how)). A connection left open does not count as use.
- **Camera and microphone.** No page of Bloop can use a microphone, and only the phone page can ask for a camera, when someone taps Scan Code. The picture is read on the phone and is not sent anywhere.

## Files and Links {#files}

- **Links.** A link names one file and dies when the session ends. One that opens a file also dies {{link.firstFetch}} after it is made if unused and {{link.window}} after first use, and allows at most {{link.maxFetches}} fetches; one that shows a file in the page has a rate limit instead. The query string is ignored and responses are not cached. Only a hash of the link is stored. A leaked link is dead long before the next person sits down.
- **A file that is something else.** Guest Files are identified by their bytes. A deck must be a real Office package with no PDF header; a PDF must not end as a ZIP; a photo or video must be what its name says. Mismatches are refused, and the served type comes from detection, never the name.
- **Active content.** Decks with macros, ActiveX or embedded programs are refused. Opened on the PC, a file is under Office's own protections as well.
- **Serving.** A file is sent with a fixed type, no sniffing, and a content policy that forbids scripts. A photo or video viewed on its own link is sandboxed.
- **Typed links.** A phone without an Account sends its links when it taps Open on Screen. Only https addresses of public sites are taken, Bloop's server fetches nothing from them, and they are dropped when the session ends.
- **Video links.** A video from YouTube, Vimeo, Loom or TED plays from its own site, in a sandboxed frame that cannot take over the tab.
- **Decompression bombs.** The server inflates one small part of a deck and caps the entry count and ratios. A deck that lies about its sizes could still stall PowerPoint on one PC for one session, and that is accepted.
- **Unwanted content.** Anyone who can scan a code could send a file to that screen. A Guest File or a guest's web link shows when the phone that sent it taps Open on Screen, and nobody at the Screen has to approve it first, so it can be seen before anyone in the room has agreed to it. What limits this: a code connects one phone only, is shown for {{code.ttl}}, works for less than a minute after that and leaves the Screen once used; anyone at the Screen can turn a phone away with Back before it opens files, take its files off with End after that, and report them (while a file fills the Screen, Stop Presenting near the top leads back to the Screen's page, where the file stays until End, with End and Report beside it); and Bloop deletes a Guest File when the session ends or its phone is disconnected before it opens files, and may keep a copy as evidence only if it was reported.

## What Your Network Must Allow {#network}

Allow bloop.here and {{hosts.files}} over HTTPS: the first serves the pages and the original files a Screen opens, the second converted slides and the previews and downloads of the Library. The Screen and the phone each keep a secure WebSocket connection to bloop.here open for the whole session, so a proxy should not close it. To play video links, allow their sites too: www.youtube-nocookie.com, player.vimeo.com, www.loom.com and embed.ted.com, and what those load.

## The Room PC {#lectern}

Malware on the PC could copy a file it is shown. That is true of any presenting method, a USB stick included, and Bloop limits it to the files approved for that session. The Screen's own credential cannot list files, choose files, or make links beyond the approved ones: at most 6 links per file, and every one is recorded. Links die at the end, and the phone's End revokes everything on the server, so the end never depends on the PC.

## What Remains Open {#open}

- A stolen phone that is already unlocked is out of scope.
- Whether PowerPoint, fetching a link, and the browser leave through the same network address is a field question, so link binding to an address is logged rather than enforced by default.
- What remains on a real PC after sign-out and reboot has not been measured on real room PCs. [What Stays on the PC](/articles/what-stays-on-the-pc) says what is known.
- There is no external audit or penetration test yet, and no Cyber Essentials certificate yet. The [Security page](/security#audit) will carry the dates once they are booked.

## Checking It Yourself {#verify}

Most mitigated threats have a test with the threat's id in its name, and those tests run on every change to the code. For a walkthrough of the current model, or a questionnaire your team already uses, write to <{{email}}>.
