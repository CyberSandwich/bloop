---
kind: legal
order: 4
title: Accessibility
description: How accessible Bloop is, the problems we know about, and how to report one.
effective: {{releaseDay}}
version: 1.0
---

Bloop wants everyone to be able to put a file on a shared screen, whatever their eyesight, hearing, movement or way of reading. This statement covers bloop.here: the site pages, the Screen page a room PC opens, and the phone page your camera opens. It says how accessible they are today, the problems we know about and what we are doing about them.

## How Accessible Bloop Is {#how}

You should be able to:

- use the pages with a keyboard alone, and with a screen reader on the phone or the room PC
- zoom the site pages up to 200 percent, and read them at a width of 320 pixels without scrolling sideways
- turn off motion: with reduced motion set on your device, Bloop's animations stop
- pair a Screen without the QR code, by typing the code the Screen shows at [bloop.here/code](/code)
- approve on your phone rather than at the PC, so nothing is typed on a shared keyboard

Some parts are not fully accessible yet. They are listed under [Known Problems](#problems), each with a way around it.

## Compliance Status {#status}

Bloop aims to meet the Web Content Accessibility Guidelines (WCAG) version 2.2 at level AA. It is partially compliant: most of it meets the standard, and the problems listed below do not yet.

## Known Problems {#problems}

- **Accessibility is checked by hand, not on every change.** Bloop does not run automated accessibility checks each time a page changes, so a state such as the Ending Soon warning or a message that appears and fades can be missed. *Way around:* if something does not work with your setup, tell us (below). *Plan:* add automated checks for every page and every state.
- **Windows contrast themes are untested on the QR code.** The Screen keeps its QR code dark on white in a contrast theme, but this has not been tried on a Windows PC. *Way around:* type the code the Screen shows at [bloop.here/code](/code) on your phone. *Plan:* test it in each Windows theme.
- **Small Screen text at 125 or 150 percent scaling.** When a room PC scales its display, or the browser is zoomed, the Screen page can fall back to a narrower layout whose address and code are small. *Way around:* zoom the browser back to 100 percent or make the window full screen. *Plan:* try it on more room PCs.
- **The moving shine on the home page.** An orange shine moves through the word "Anywhere" in the heading of [the home page](/home), and the letters it passes have too little contrast with the page. *Way around:* set reduced motion on your device; the word is then plain dark text. *Plan:* look at a darker orange when this page is next reviewed.

## Report a Problem {#report}

If you find a problem not listed here, or you need something from Bloop in another format, such as large print or plain text, email <{{email}}> with "Accessibility" in the subject. Say which page, what you were trying to do and what you use (for example, a screen reader or zoom). Bloop will reply within 5 working days.

## Enforcement {#enforcement}

The Equality and Human Rights Commission (EHRC) enforces the Equality Act 2010 in England, Scotland and Wales. If you are not happy with how Bloop answers your report, contact the [Equality Advisory and Support Service (EASS)](https://www.equalityadvisoryservice.com/). In Northern Ireland, contact the [Equality Commission for Northern Ireland](https://www.equalityni.org/).

## How This Was Prepared {#prepared}

This statement was prepared on 2026-11-25 from Bloop's own testing: checks by hand on phones and desktop browsers. No external audit has been done yet. Bloop will review it when the pages change, and at least once a year.

## What Changed {#changes}

- {{releaseDay}}: the list of known problems changed. The QR code keeps its colors in a contrast theme, the Screen's list of files is back, and in a browser without popovers another file is chosen from the phone only, the phone shows no countdown any more, and the moving shine on the home page is new.
- Version 1.0, 2026-11-25: first published version.
