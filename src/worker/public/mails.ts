// The mails about reports and public pages. Any reply is an appeal or a complaint: no word in the subject is asked for.
// As every mail of bloop's: pure, through `render`, each value on one line (`stripControls`).
import { type Email, render, stripControls, type TemplateConfig } from "../auth/templates.ts";
import type { Notice } from "./checks.ts";

/** To a reporter who gave an address. `answer`: whether a second mail follows, which a child abuse report never gets. */
export const reportReceived = (v: { hours: number; answer: boolean }, c: TemplateConfig): Email =>
  render(c, "Your Report Has Arrived", [
    `Thank you. A person looks at it within ${v.hours} hours${v.answer ? ", and you get an email once it's decided" : ""}. Bloop may take it down, limit the account, or leave it up. The page's owner isn't told who reported it.`,
    "If you don't want more mail about this, say so in a reply.",
    "If a child is in danger now, call 999.",
  ]);

/** To the reporter, once decided: what was done, never about what, why or what was found. */
export const reportDecided = (v: { removed: boolean }, c: TemplateConfig): Email =>
  render(c, "Your Report Was Decided", [
    v.removed ? "What you reported was taken down." : "What you reported stays up.",
    "If you think that's wrong, reply to this email and say why. A person looks at it again.",
  ]);

export interface TakenDown {
  what: "item" | "pause" | "page" | "name" | "new_name" | "words" | "pdf";
  /** The item's title or the name. */
  title: string;
  reason: string;
}

const PART = "Part of Your File Isn't Public";
const PICTURES = "This changes nothing about its pictures.";

const TAKEN: Readonly<Record<TakenDown["what"], (title: string) => [string, string, string]>> = {
  item: (title) => ["Something of Yours Was Taken Down", `"${title}" isn't public`, "It is still in your library."],
  pause: () => ["Your Page Is Paused", "Nothing on your page is public for now", "Your library stays as it is."],
  page: () => ["Your Page Is Off", "You can't publish on Bloop any more", "Your library stays as it is."],
  name: (title) => ["Your Page Has a New Name", `Your page can't be called "${title}"`, "What is on it stays."],
  new_name: (title) => ["Your Page Keeps Its Name", `Your page can't be called "${title}"`, "It stays where it is."],
  words: (title) => [PART, `Visitors don't get the text of "${title}", nor a PDF of it`, PICTURES],
  pdf: (title) => [PART, `Visitors don't get the PDF of "${title}"`, PICTURES],
};

/** To the owner. `reason` is the admin's own sentence. */
export function publicTakenDown(v: TakenDown, c: TemplateConfig): Email {
  const [subject, line, stays] = TAKEN[v.what](stripControls(v.title));
  return render(c, subject, [
    `${line}. ${stays}`,
    `Why: ${stripControls(v.reason)}`,
    "If you think that's wrong, reply to this email and say why. A person looks at it again.",
  ]);
}

/** To the admins: what the checks of files found, or that they cannot be made. No file and no person is named. */
export function checkFound(v: Exclude<Notice, { kind: "link_listed" }>, c: TemplateConfig): Email {
  switch (v.kind) {
    case "hash_hit": {
      const list = v.need === "abuse" ? "child abuse" : "intimate";
      const lines = [
        `A file on a public page matches a known ${list} image. The page is off, the file is held and its owner wasn't told.`,
        `Open ${c.origin}/admin#reports.`,
      ];
      return { ...render(c, "Bloop File Matched", lines), about: v.need === "abuse" ? "child_safety" : "report" };
    }
    case "hash_unconfirmed": {
      const line =
        "A file on a public page is a weak match for a known image. It isn't shown until somebody has looked.";
      return { ...render(c, "Bloop File to Look At", [line, `Open ${c.origin}/admin.`]), about: "report" };
    }
    case "provider_missing":
      return render(c, "Bloop File Check Missing", [
        `${stripControls(v.provider)} is not set up or didn't pass its own test, so no new file goes public.`,
      ]);
    case "provider_back":
      return render(c, "Bloop File Check Is Back", [
        `${stripControls(v.provider)} passed its own test again. Files that waited for it are asked about now.`,
      ]);
    case "recheck_unanswered":
      return render(c, "Bloop File Checks Unanswered", [
        `Public files due for another check that got no answer for 7 days: ${v.count}. They stay public.`,
      ]);
  }
}

/** To the owner, when the name they asked for has been looked at. */
export const pageRenamed = (v: { address: string }, c: TemplateConfig): Email =>
  render(c, "Your Page Has a New Name", [
    `Your page is now at ${stripControls(v.address)}`,
    "The old address leads there for a year.",
  ]);

/** To the owner, when the first publication has been looked at. */
export const pagePublished = (v: { address: string }, c: TemplateConfig): Email =>
  render(c, "Your Page Is Public", [
    `What you published can now be opened by anyone: ${stripControls(v.address)}`,
    "To take something off, choose Only Me.",
  ]);
