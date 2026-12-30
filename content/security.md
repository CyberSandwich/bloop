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

1. **Scan.** The Screen shows a code that works once, for {{code.ttl}}. Your phone scans it and shows three numbers; you tap the one the Screen shows.
2. **Approve.** You choose Items on your phone and tap Approve. Nothing is typed on the PC.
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

1. **Scan.** The Screen shows a code that works once, for {{code.ttl}}. Your phone scans it and shows three numbers; you tap the one the Screen shows.
2. **Approve.** You choose Items from your Library on your phone and tap Approve. Nothing is typed on the PC.
3. **Show.** Bloop's server gives the Screen one short-lived link per approved Item. The Screen never gets your account, your other files, your speaker notes or a way to list them.
:::
4. **End.** You end it from your phone or the Screen, or it ends by itself: after {{session.default}} unless you change it on your phone, and never later than the limit, {{session.max}} ({{session.demoMax}} in the Demo). Every link stops working at the end.

## What Works Today {#status}

The one list of what is live. Other pages link here.

Caption: What works today and what is planned

| Feature | Status |
| --- | --- |
| The Demo, with Bloop's sample files | Live |
| Accounts by invite, with email codes and passkeys | Live |
| Your Library: upload, rename, Trash, Export, Delete Account | Live |
| PowerPoint, PDF, Word, Excel, text, photos and videos, converted to show in the browser | Live |
| Speaker notes on your phone | Live |
:::preview
| Pairing a Screen by QR or typed code, approval on the phone | Live |
| Choosing the Session length on your phone | Live |
| Controlling the Screen from your phone (next, previous, present) | Live |
| Guest Files from a phone: PowerPoint and PDF | Live |
| Guest photos (JPEG, PNG) and videos (MP4, MOV), cleaned on the phone | Live |
:::
:::open
| Pairing a Screen by QR or typed code, approval on the phone | Live |
| Choosing the Session length on your phone | Live |
| Controlling the Screen from your phone (next, previous, present) | Live |
| Guest Files from a phone without an Account | Live |
| Reporting a file from the Screen or the Report page | Live |
:::
| Microsoft OneDrive log-in and files | Planned |
| Dropbox, Google Drive™, Box | Planned |
| Registered rooms (the phone warns about a screen that is not registered) | Planned |
| Guest passes required by IT for a room | Planned |
| Access log export for IT teams, turned on per organization on request | Built |

## Where It Runs {#where}

:::preview
Bloop runs on Cloudflare Workers. Its database (D1) and Guest File storage (R2) are held in Cloudflare's EU jurisdiction, and Session state lives in Durable Objects in the same jurisdiction. Each request is handled at the nearest Cloudflare data center, so Bloop says "stored in the EU", never "UK only". Who processes what, and for how long: [Privacy, Who Helps Run Bloop](/privacy#processors) and [How Long Bloop Keeps It](/privacy#retention).

## Encryption and Links {#encryption}

- HTTPS only, with HSTS for 2 years; bloop.here is on browsers' HTTPS-only list.
- A strict Content Security Policy with Trusted Types on every page, no third-party scripts except Cloudflare's bot check on the log-in, invite and report pages, and no framing.
- A link to an Item works only during its Session. A link that opens a file dies {{link.firstFetch}} after it is made if unused and {{link.window}} after its first use, and allows at most {{link.maxFetches}} fetches; a link that shows a picture in the page lasts the Session, under its own rate limit. Bloop stores only a hash of each link.
- Session IDs and pairing secrets are random (128 to 256 bits) and stored only as hashes.
- When OneDrive is live: your Microsoft access is encrypted per user with AES-256-GCM, under a key held outside the database, so a copy of the database alone reveals nothing usable. Access is read-only, and no Microsoft access token lasts more than 1 hour.
- Guest Files are checked by their bytes, not their names. Decks with macros, ActiveX or embedded programs are refused. A file is sent with a fixed type and a strict content policy.

## What the PC Holds {#pc}

A Session ID in the browser's session storage and a link to each approved Item in the page's memory, both cleared when the Session ends. While a file is open, PowerPoint holds the copy it opened. When OneDrive is live, PowerPoint may also get a Microsoft download link for the file, which can work for up to 1 hour.
:::
:::open
Bloop runs on Cloudflare Workers. Its database (D1), your Library and Guest Files (R2), and Session and Library state (Durable Objects) are held in Cloudflare's EU jurisdiction. Files are converted in Cloudflare's EU jurisdiction too. The few things kept outside the EU, such as Bloop's own logs and the converter's program image, are listed in [Privacy 8.1](/privacy#8.1). Each request is handled at the nearest Cloudflare data center, so Bloop says "stored in the EU", never "UK only". The database can be restored to any minute in the last 30 days; files are never copied into that history, so a file deleted for good is gone, except for a copy kept as evidence. Who processes what, and for how long: [Privacy, Who Helps Run Bloop](/privacy#processors) and [How Long Bloop Keeps It](/privacy#retention).

## Your Files {#files}

- **Uploads** go over HTTPS to storage in the EU, in parts that resume if your connection drops. Each upload link is for one part of one file.
- **Checks.** Every file is checked by its bytes, not its name, once it arrives. Files with macros, ActiveX, embedded programs, scripts in a PDF or links to outside content are refused, and a file is never stored as a type other than the one its bytes prove.
- **Conversion.** To show a file in the browser, Bloop converts it in an isolated virtual machine with no internet access, destroyed after each job, with a time limit at every step; macros never run. Each output is checked before it is stored.
- **Separate address.** Converted slides reach a Screen from a separate Bloop address, or from bloop.here where a network blocks that one; original files come from bloop.here. Every file is sent with a fixed type and a policy that forbids scripts.
- **At rest.** Cloudflare encrypts the database and stored files at rest. They are not end-to-end encrypted: Bloop's server reads a file to convert and show it.
- **Your Library only.** Every request for a file is checked against its owner, its status and its version at the moment it is fetched, so a deleted, trashed or disabled file stops at once, even on a Screen. A Screen that has lost its connection can show the open slide for a few minutes more; End on the Screen takes it off at once.

:::
## Who Can See Your Files {#access}

- **You**, on any device where you are logged in.
- **A Screen**, only the Items you approve, only during the Session. Bloop sends speaker notes only to your phone, though a .pptx opened on the Screen is your original file and still contains its own notes.
- **The person who runs Bloop** can technically open any file or record Bloop stores. Bloop's admin tools never show a file's name or open its contents: they can only keep a copy of a file as evidence and, after a report, disable it ([how long a copy is kept](/privacy#5.5)), and every action is recorded with its reason. The full rule: [Privacy, Who Can See Your Data](/privacy#access).
- **No one else.** Bloop has no other staff, and does not sell or share files.

:::open
## Log In {#sign-in}

- Accounts are by invite only. An invite is a random 256-bit link, stored only as a hash, bound to one email, single use, and valid for {{retention.invite}}. Opening the link never uses it up.
- Log-in uses a 6-digit code sent to your email, valid for {{limits.emailCode}} and 5 tries, or a passkey. A code is stored only as a keyed hash, and never appears in an email's subject.
- Adding a passkey, changing your email or deleting your Account asks you to confirm again with a fresh code or your passkey; adding a passkey or changing your email also sends a notice to your email.
- Your log-in is a `__Host-` cookie, replaced at every log-in, that lasts 30 days unused and 90 days at most. Account lists your sign-ins and live Screens; you can end any one, or log out everywhere.
- Your email is the way back into your Account, so anyone who controls your mailbox can log in as you. Protect it with its own multi-factor log-in.

## Encryption and Links {#encryption}

- HTTPS only, with HSTS for 2 years; bloop.here is on browsers' HTTPS-only list.
- A strict Content Security Policy with Trusted Types on every page, no third-party scripts except Cloudflare's bot check on the log-in, invite and report pages, and no framing.
- A link to an Item works only during its Session. A link that opens a file dies {{link.firstFetch}} after it is made if unused and {{link.window}} after its first use, and allows at most {{link.maxFetches}} fetches; a link that shows a picture or converted slides in the page lasts the Session, under its own rate limit. A preview of your own file lasts 5 minutes. Bloop stores only a hash of each link.
- Session IDs and pairing secrets are random (128 to 256 bits) and stored only as hashes.
- When OneDrive is live: your Microsoft access is encrypted per user with AES-256-GCM, under a key held outside the database, so a copy of the database alone reveals nothing usable. Access is read-only, and no Microsoft access token lasts more than 1 hour.

## What the PC Holds {#pc}

A Session ID in the browser's session storage and a link to each approved Item in the page's memory, both cleared when the Session ends. While a file is open, PowerPoint holds the copy it opened. Slides shown in the browser are held in the page's memory until the Session ends at the latest; Bloop tells the browser not to cache them. When OneDrive is live, PowerPoint may also get a Microsoft download link for the file, which can work for up to 1 hour.
:::

## What Can Stay Behind {#stay}

A downloaded copy, recent file names and opened tabs with their history can stay until the PC's profile is wiped. No web page can remove them. The Screen says so when a Session ends: "Delete {file} from Downloads before you leave." [What Stays on the PC](/articles/what-stays-on-the-pc) goes through each place.

## Log In and Permissions {#permissions}

When OneDrive arrives:

- Bloop asks Microsoft for read-only access to OneDrive (`Files.Read`). Microsoft grants that for the whole OneDrive; Bloop reads one folder and records every read. Where your tenant allows it, the app folder limits access at Microsoft's side, but then only files in that folder appear.
- **Removing access:** once OneDrive is connected, tap Disconnect OneDrive on any phone while you approve: Bloop deletes its stored access and every log-in ends at once, a lost phone's included. You may also be able to remove Bloop in My Apps (myapplications.microsoft.com); your IT team can remove it for everyone in Microsoft Entra. After a removal there, a cached Microsoft token can work until it expires, about an hour.

## Threats Bloop Plans For {#threats}

:::preview
- **QR relay or a sticker over the code:** the phone asks you to pick the number the Screen shows before Approve.
- **Shoulder surfing:** a seen code is already used or soon expires, and the first phone to claim it locks the pairing.
- **Forgotten Session:** it ends by itself when its time runs out.
- **Unwanted content:** a Guest File never opens by itself; someone at the Screen must click Open.
- **Wrong screen:** the phone says to approve only a Screen you can see in front of you.
- **Lost phone:** see [Log In and Permissions](#permissions).
:::
:::open
- **QR relay or a sticker over the code:** the phone asks you to pick the number the Screen shows before Approve, and a logged-in phone is checked before a code is spent.
- **Shoulder surfing:** a seen code is already used or soon expires, and the first phone to claim it locks the pairing.
- **Forgotten Session:** it ends by itself when its time runs out.
- **Unwanted content:** a Guest File never opens by itself; someone at the Screen must click Open, and anyone there can press End or Report.
- **A harmful file:** checked by its bytes, converted in an isolated machine with no internet access, and sent with a fixed type and a policy that forbids scripts.
- **Wrong screen:** the phone says to approve only a Screen you can see in front of you.
- **Stolen log-in or lost phone:** end that log-in, or log out everywhere, from Account on any device.
:::

The full threat model, written for IT teams: [Threat Model for IT Teams](/articles/threat-model-for-it-teams).

## If Something Goes Wrong {#incidents}

If a breach puts people's data at risk, Bloop tells affected people and organizations without undue delay, and the ICO within 72 hours where the law requires it. The first step for a breach of stored Microsoft access is published: rotate the client secret, which makes every stolen token useless ([how the token store works](/articles/threat-model-for-it-teams#token-store)).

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
- **A record of use.** Approvals and ends are recorded: which Items, which Screen and when, and whose Account, if one was used (no file contents, tokens or IP addresses). An export for your organization is available on request.
- **Tested.** Most threats Bloop mitigates have a named test that runs on every change.
:::
:::open
- **Nothing to install.** The Screen is a web page; PowerPoint opens files read-only from a link that expires, and other files show in the browser.
- **The PC gets little.** Never an account, a way to list files, speaker notes, or a way to approve.
- **A record of use.** Approvals and ends are recorded: which Items, which Screen and when, and whose Account, if one was used (no file contents, tokens or IP addresses). An export for your organization is available on request.
- **Tested.** Most threats Bloop mitigates have a named test that runs on every change.
:::
- **Questions or a review:** email <{{email}}>. Where data is kept and for how long: [Where It Runs](#where) and [Privacy, How Long Bloop Keeps It](/privacy#retention).

## Status {#audit}

No external audit or penetration test yet, and no Cyber Essentials certificate yet. The threat model is written down, and [Threat Model for IT Teams](/articles/threat-model-for-it-teams) explains it. Dates will be added here once each is booked.

## What Changed {#changes}

:::preview
- {{releaseDay}}, to Version 1.0: the phone shows three numbers to pick from, [who can see your files](#access), what the PC holds, what is recorded, and which threats have a test.
- Version 1.0, 2026-11-25: first published version.
- Earlier versions were shown for review before this one; they are replaced and never took effect.
:::
:::open
- Version 2.0, 2026-11-25: Accounts, the Library, conversion, who can see your files, log-in, and the restore history.
- Version 1.0, 2026-11-25: first published version, before Accounts.
:::
