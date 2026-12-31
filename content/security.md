---
:::preview
kind: legal
order: 3
title: Security
description: What Bloop holds, where it runs, what can stay on a PC, and how to report a problem.
panel: true
effective: {{releaseDay}}
version: 1.0
---

Bloop puts a file on a shared screen without putting your account there. This page is for the people who look after those screens: what Bloop holds, where it runs, what can stay on a PC, and how to reach us. The articles explain each part in more depth, starting with [How Bloop Works](/articles/how-bloop-works).

## How It Works {#how}

1. **Scan.** The Screen shows a code that works once: it is shown for {{code.ttl}} and stays good a little longer. Your phone scans it, and the Screen says Connected.
2. **Present.** You choose Items on your phone and tap Open on Screen. Nothing is typed on the PC.
3. **Show.** Bloop's server gives the Screen one short-lived link per approved Item. The Screen never gets your account, your other files or a way to list them.
:::
:::open
kind: article
order: 5
title: Security
description: How Bloop protects your files, where they live, who can see them, what can stay on a PC, and how to report a problem.
published: 2026-11-25
datePending: true
---

Bloop puts a file on a shared screen without putting your account there. This page is for the people who use it and the people who look after those screens: how files are stored and shown, where they live, who can see them, what can stay on a PC, and how to reach Bloop. The articles explain each part in more depth, starting with [How Bloop Works](/articles/how-bloop-works).

## How It Works {#how}

1. **Scan.** The Screen shows a code that works once: it is shown for {{code.ttl}} and stays good a little longer. Your phone scans it, and the Screen says Connected.
2. **Present.** You choose Items from your Library on your phone and tap Open on Screen. Nothing is typed on the PC.
3. **Show.** Bloop's server gives the Screen one short-lived link per approved Item. The Screen never gets your account, your other files or a way to list them. Bloop sends speaker notes only to your phone, though a .pptx opened on the Screen is your original file and still contains its own notes.
:::
4. **End.** You end it from your phone or the Screen, or it ends by itself after about {{session.default}} without use, or, outside the Demo, after about {{session.apart}} while a PDF or PowerPoint file is open in a window of its own. Presenting, turning pages and opening files count as use, on your phone or at the Screen, and so does a video that plays on the Screen, except one from TED. Opening the same file in PowerPoint again does not count. What you do in another window does not count either, because Bloop cannot see it. Bloop warns you 5 minutes before, on the Screen and on your phone if its page is open, and a tap on the phone adds time, up to the limit in the Demo. With nothing pressed on your phone, a Session ends after {{session.max}} at the latest; one in the Demo ends {{session.demoMax}} after it started at the latest, whatever is done. Every link stops working at the end.

## What Works Today {#status}

The one list of what is live. Other pages link here.

Caption: What works today

| Feature | Status |
| --- | --- |
| The Demo, with Bloop's sample files | Live |
| Accounts, limited in number, with email codes and passkeys | Live |
| Your Library: upload, rename, Trash, Export, Delete Account | Live |
| PowerPoint, PDF, Word, Excel, text, photos and videos, converted to show in the browser | Live |
| Speaker notes on your phone | Live |
:::preview
| Pairing a Screen by QR or typed code, approval on the phone | Live |
| Scan Code: the phone page reads the Screen's code with the phone's camera | Live |
| A Session that stays open while it is used and ends by itself when it is not | Live |
| Controlling the Screen from your phone (next, previous, present) | Live |
| Video links on the Screen: YouTube, Vimeo and Loom, controlled from your phone, and TED, started at the Screen | Live |
| Adding and removing files during a Session, when you are logged in | Live |
| Saving a file from the Session on the phone that presents, except in the Demo | Live |
| Guest Files from a phone: PDF, and PowerPoint when Bloop can convert it | Live |
| Guest photos (JPEG, PNG) and videos (MP4, MOV), cleaned on the phone | Live |
| Guest web links, and folders to sort what a guest sends | Live |
:::
:::open
| Pairing a Screen by QR or typed code, approval on the phone | Live |
| Scan Code: the phone page reads the Screen's code with the phone's camera | Live |
| A Session that stays open while it is used and ends by itself when it is not | Live |
| Controlling the Screen from your phone (next, previous, present) | Live |
| Video links on the Screen: YouTube, Vimeo and Loom, controlled from your phone, and TED, started at the Screen | Live |
| Adding and removing files during a Session, when you are logged in | Live |
| Saving a file from the Session on the phone that presents, except in the Demo | Live |
| Guest Files and web links from a phone without an Account, sorted into folders if you like | Live |
| Reporting a file from the Screen or the Report page | Live |
:::

## Where It Runs {#where}

:::preview
Bloop runs on Cloudflare Workers. Its database (D1) and Guest File storage (R2) are held in Cloudflare's EU jurisdiction, and Session state lives in Durable Objects in the same jurisdiction. Each request is handled at the nearest Cloudflare data center, so Bloop says "stored in the EU", never "UK only". Who processes what, and for how long: [Privacy, Who Helps Run Bloop](/privacy#processors) and [How Long Bloop Keeps It](/privacy#retention).

## Encryption and Links {#encryption}

- HTTPS only, with HSTS for 2 years; bloop.here is on browsers' HTTPS-only list.
- A strict Content Security Policy with Trusted Types on every page, and no third-party scripts except Cloudflare's bot check on the log-in, invite and report pages. No other site can frame a page of Bloop. The only other sites a page of Bloop frames are that bot check and the players of video links (YouTube, Vimeo, Loom and TED).
- A link to an Item works only during its Session. A link that opens a file dies {{link.firstFetch}} after it is made if unused and {{link.window}} after its first use, and allows at most {{link.maxFetches}} fetches; a link that shows a picture, a text or a video in the page lasts the Session at most, under its own rate limit. A link that saves a file on your phone dies after 1 minute if unused. Bloop stores only a hash of each link.
- Session IDs and pairing secrets are random (128 to 256 bits) and stored only as hashes.
- Guest Files are checked by their bytes, not their names. Decks with macros, ActiveX or embedded programs are refused. A file is sent with a fixed type and a strict content policy.

## What the PC Holds {#pc}

A Session ID in the browser's session storage and a link to each approved Item in the page's memory. Until the Screen has reached the address converted slides come from, session storage holds that address too. All of it is cleared when the Session ends. A Screen that has lost its connection learns of the end late: it stops showing the file within about 7 minutes of losing it, and clears the rest when it is connected again, someone presses End on it or the tab closes. While a file is open, PowerPoint holds the copy it opened.
:::
:::open
Bloop runs on Cloudflare Workers. Its database (D1), your Library and Guest Files (R2), and Session and Library state (Durable Objects) are held in Cloudflare's EU jurisdiction. Files are converted in Cloudflare's EU jurisdiction too. The few things kept outside the EU, such as Bloop's own logs and the converter's program image, are listed in [Privacy 8.1](/privacy#8.1). Each request is handled at the nearest Cloudflare data center, so Bloop says "stored in the EU", never "UK only". The database can be restored to any minute in the last 30 days; files are never copied into that history, so a file deleted for good is gone, except for a copy kept as evidence. Who processes what, and for how long: [Privacy, Who Helps Run Bloop](/privacy#processors) and [How Long Bloop Keeps It](/privacy#retention).

## Your Files {#files}

- **Uploads** go over HTTPS to storage in the EU, in parts that resume if your connection drops. Each upload link is for one part of one file.
- **Checks.** Every file is checked by its bytes, not its name, once it arrives. Files with macros, ActiveX, embedded programs, scripts in a PDF or links to outside content are refused, and a file is never stored as a type other than the one its bytes prove.
- **Conversion.** To show a file in the browser, Bloop converts it in an isolated virtual machine with no internet access, destroyed after each job, with a time limit at every step; macros never run. Each output is checked before it is stored.
- **Separate address.** Converted slides reach a Screen from a separate Bloop address, or from bloop.here where a network blocks that one; original files come from bloop.here. Every file is sent with a fixed type and a policy that forbids scripts.
- **At rest.** Cloudflare encrypts the database and stored files at rest. They are not end-to-end encrypted: Bloop's server reads a file to convert and show it.
- **Your Library only.** Every request for a file is checked against its owner, its status and its version at the moment it is fetched, so each new fetch of a deleted, trashed or disabled file is refused at once. What a Screen has already read can stay on it until the Session ends: the open slide, the ones shown before it and up to ten after it, which it reads ahead. End on the Screen takes them off at once. A Screen that has lost its connection can still show these for a few minutes, even after the Session has ended.

:::
## Who Can See Your Files {#access}

- **You**, on any device where you are logged in.
- **A Screen**, only the Items you approve, only during the Session. Bloop sends speaker notes only to your phone, though a .pptx opened on the Screen is your original file and still contains its own notes.
- **The person who runs Bloop** can technically open any file or record Bloop stores. Bloop's admin tools never show a file's name or open its contents: they can only keep a copy of a file as evidence and, after a report, disable it ([how long a copy is kept](/privacy#5.5)), and every action is recorded with its reason. A report sent from a Screen can hold a link's address, and the admin tools show it. The full rule: [Privacy, Who Can See Your Data](/privacy#access).
- **No one else.** Bloop has no other staff, and does not sell or share files.

:::open
## Log In {#sign-in}

- An Account is opened from an invite or, when sign-up is open and places are left, with a code sent to your email. An invite is a random 256-bit link, stored only as a hash, bound to one email, single use, and valid for {{retention.invite}}. Opening the link never uses it up.
- Log-in uses a 6-digit code sent to your email, valid for {{limits.emailCode}} and 5 tries, or a passkey. A code is stored only as a keyed hash, and never appears in an email's subject. Where Log In offers Google or Microsoft, the first log-in with one also needs a code sent to your email.
- Adding a passkey, changing your email or deleting your Account asks you to confirm again with a fresh code or your passkey; adding a passkey or changing your email also sends a notice to your email.
- Your log-in is a `__Host-` cookie, replaced at every log-in, that lasts 30 days unused and 90 days at most. Settings lists your sign-ins and live Screens; you can end any one, or log out everywhere.
- Your email is the way back into your Account, so anyone who controls your mailbox can log in as you. Protect it with its own multi-factor log-in.

## Encryption and Links {#encryption}

- HTTPS only, with HSTS for 2 years; bloop.here is on browsers' HTTPS-only list.
- A strict Content Security Policy with Trusted Types on every page, and no third-party scripts except Cloudflare's bot check on the log-in, invite and report pages. No other site can frame a page of Bloop. The only other sites a page of Bloop frames are that bot check and the players of video links (YouTube, Vimeo, Loom and TED).
- A link to an Item works only during its Session. A link that opens a file dies {{link.firstFetch}} after it is made if unused and {{link.window}} after its first use, and allows at most {{link.maxFetches}} fetches; a link that shows a picture, a text, a video or converted slides in the page lasts the Session at most, under its own rate limit. A link that saves a file on your phone dies after 1 minute if unused. A preview of your own file lasts 5 minutes. Bloop stores only a hash of each link.
- Session IDs and pairing secrets are random (128 to 256 bits) and stored only as hashes.

## What the PC Holds {#pc}

A Session ID in the browser's session storage and a link to each approved Item in the page's memory. Until the Screen has reached the address converted slides come from, session storage holds that address too. Slides the Screen has read, up to ten ahead included, are in the page's memory as well; Bloop tells the browser not to cache them. All of it is cleared when the Session ends. A Screen that has lost its connection learns of the end late: it stops showing the file within about 7 minutes of losing it, and clears the rest when it is connected again, someone presses End on it or the tab closes. While a file is open, PowerPoint holds the copy it opened.
:::

## What Can Stay Behind {#stay}

A downloaded copy, recent file names, opened tabs with their history and what a video link's own site stores can stay until the PC's profile is wiped. Bloop's page cannot remove them. The Screen says so when a Session ends: "Delete {file} from Downloads before you leave." [What Stays on the PC](/articles/what-stays-on-the-pc) goes through each place. A file saved on the phone that presents stays there until someone deletes it.

## Threats Bloop Plans For {#threats}

:::preview
- **QR relay or a sticker over the code:** the Screen says Connected as soon as a phone connects, before anything is shown.
- **Shoulder surfing:** a seen code is already used or soon expires, and the first phone to claim it locks the pairing.
- **Forgotten Session:** it ends by itself when nobody uses it ([the exact times](#how)).
- **Unwanted content:** a Guest File or a guest's web link shows when the phone that sent it taps Open on Screen; nobody at the Screen has to approve it first. A code connects one phone only and leaves the Screen once used; anyone at the Screen can turn a phone away with Back before it opens files, take its files off with End after that, and report it; Bloop deletes a Guest File when its Session ends or its phone is disconnected before it opens files, and may keep a copy as evidence only if it was reported.
- **Wrong screen:** nothing is shown until you tap Open on Screen, and you can end the Session from your phone.
:::
:::open
- **QR relay or a sticker over the code:** the Screen says Connected as soon as a phone connects, before anything is shown, and a logged-in phone is checked before a code is spent.
- **Shoulder surfing:** a seen code is already used or soon expires, and the first phone to claim it locks the pairing.
- **Forgotten Session:** it ends by itself when nobody uses it ([the exact times](#how)).
- **Unwanted content:** a Guest File or a guest's web link shows when the phone that sent it taps Open on Screen; nobody at the Screen has to approve it first. A code connects one phone only and leaves the Screen once used; anyone at the Screen can turn a phone away with Back before it opens files, take its files off with End after that, and report it; Bloop deletes a Guest File when its Session ends or its phone is disconnected before it opens files, and may keep a copy as evidence only if it was reported.
- **A harmful file:** checked by its bytes, converted in an isolated machine with no internet access, and sent with a fixed type and a policy that forbids scripts.
- **Wrong screen:** nothing is shown until you tap Open on Screen, and you can end the Session from your phone.
- **Stolen log-in or lost phone:** end that log-in, or log out everywhere, from Settings on any device.
:::

The full threat model, written for IT teams: [Threat Model for IT Teams](/articles/threat-model-for-it-teams).

## If Something Goes Wrong {#incidents}

If a breach puts people's data at risk, Bloop tells affected people and organizations without undue delay, and the ICO within 72 hours where the law requires it.

## Report a Problem {#report}

:::preview
Found a security problem? Thank you; please tell us.

- **How:** email <{{email}}> with "Security" in the subject. Do not post it in public. Include what you found, how to reproduce it, and its impact.
- **What happens next:** an acknowledgement within 5 working days, then updates until it is fixed. Bloop will credit you if you wish.
- **In scope:** bloop.here.
- **Out of scope:** Cloudflare, Microsoft, Tally and Apple (report to them); denial of service, spam or social engineering; findings that need a rooted or unlocked device.
- **Rules:** test only with your own accounts and the Demo; do not access, change or keep other people's data; stop and report once you find a problem; give Bloop reasonable time to fix it before you publish.
- **Safe harbor:** Bloop will not take legal action against good-faith research that follows this policy.
- To report unlawful content rather than a security problem, see [Terms, Guest Files](/terms#guest-files).
:::
:::open
Found a security problem? Thank you; please tell Bloop.

- **How:** email <{{email}}> with "Security" in the subject. Do not post it in public. Include what you found, how to reproduce it, and its impact.
- **What happens next:** an acknowledgement within 5 working days, then updates until it is fixed. Bloop will credit you if you wish.
- **In scope:** bloop.here and the address Bloop serves files from.
- **Out of scope:** Cloudflare, Microsoft, Tally and Apple (report to them); denial of service, spam or social engineering; findings that need a rooted or unlocked device.
- **Rules:** test only with your own Account and the Demo; do not access, change or keep other people's data or files; stop and report once you find a problem; give Bloop reasonable time to fix it before you publish.
- **Safe harbor:** Bloop will not take legal action against good-faith research that follows this policy.
- To report illegal content rather than a security problem, see [Terms, Reports, Removal and Suspension](/terms#reports).
:::

Machine-readable: [/.well-known/security.txt](/.well-known/security.txt).

## For IT Teams {#it}

If you look after shared PCs and want to know what Bloop does on them:

:::preview
- **Nothing to install.** The Screen is a web page; PowerPoint opens files read-only from a link that expires.
- **The PC gets little.** Never an account, a way to list files, or a way to approve.
- **A record of use.** Approvals and ends are recorded: which Items, which Screen and when, and whose Account, if one was used (no file contents, tokens or IP addresses).
- **Tested.** Most threats Bloop mitigates have a named test that runs on every change.
:::
:::open
- **Nothing to install.** The Screen is a web page; PowerPoint opens files read-only from a link that expires, and other files show in the browser.
- **The PC gets little.** Never an account, a way to list files, or a way to approve.
- **A record of use.** Approvals and ends are recorded: which Items, which Screen and when, and whose Account, if one was used (no file contents, tokens or IP addresses).
- **Tested.** Most threats Bloop mitigates have a named test that runs on every change.
:::
- **Questions or a review:** email <{{email}}>. Where data is kept and for how long: [Where It Runs](#where) and [Privacy, How Long Bloop Keeps It](/privacy#retention).

## Status {#audit}

No external audit or penetration test yet, and no Cyber Essentials certificate yet. The threat model is written down, and [Threat Model for IT Teams](/articles/threat-model-for-it-teams) explains it. Dates will be added here once each is booked.

## What Changed {#changes}

:::preview
- {{releaseDay}}, to Version 1.0: the phone asks for no number any more, and the Screen says Connected in its place; a Session ends by itself after a time without use ([how](#how)); the phone that presents can save a file, and its page can scan the code; files can be added and removed during a Session; video links play on the Screen, from their own sites; [who can see your files](#access) is new; what the PC holds, what can stay behind, what is recorded, which threats have a test and what a page of Bloop may frame are said more exactly; the parts about connecting file services are gone, because Bloop connects to none; the export of records for IT teams is no longer offered; and the list of what works no longer names registered rooms or guest passes; and a Guest File no longer waits for someone to press Show at the Screen, but opens when the phone that sent it taps Open on Screen, so nobody in the room has to approve it first ([what protects a room](#threats)); and a phone without an Account can also send web links and sort what it sends into folders ([what works](#status)).
- Version 1.0, 2026-11-25: first published version.
- Earlier versions were shown for review before this one; they are replaced and never took effect.
:::
:::open
- Version 2.0, {{releaseDay}}: Accounts, the Library, conversion, who can see your files, log-in, and the restore history; a Session that ends by itself after a time without use ([how](#how)), with no number to match; a Guest File that no longer waits for someone to press Show at the Screen, but opens when the phone that sent it taps Open on Screen, so nobody in the room has to approve it first ([what protects a room](#threats)); web links and folders for a phone without an Account ([what works](#status)); and what can stay on a PC or a phone ([what can stay](#stay)).
- Version 1.0, 2026-11-25: first published version, before Accounts.
:::
