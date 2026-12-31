// A member's public name: what counts as the same name, and the names nobody gets. Its form is page-name.js, which the
// browser reads too. Pure, for both Workers. `bloop.here/<name>` is the public page, so every first path of the app is a
// reserved word here: test/public/names.test.ts reads the routes, pages and assets and fails when a new one is missing.
import { isNewPageName, isPageName, nameOf } from "../../../public/js/shared/page-name.js";

export { nameOf };

/** Names that look alike have one skeleton, which is the key of `public_name`: never shown, only compared. */
export const skeleton = (name: string): string =>
  nameOf(name)
    .replaceAll("-", "")
    .replaceAll("0", "o")
    .replaceAll(/[1i]/g, "l")
    .replaceAll("rn", "m")
    .replaceAll("vv", "w");

/** First paths of the app, then of the public host (its asset folder is `assets`). */
const PATHS = `
  api auth fonts css img dev proto open index restricted
  account admin articles accessibility code demo invite library privacy privacy-2026-11-24 public-terms report security signin terms
  settings page
  assets
`;

/** Pages bloop may want, and what a stranger would trust: roles, services, universities by their short name. */
const WORDS = `
  about abuse accounts administrator app apps billing blog careers contact copyright dashboard docs download downloads
  explore faq features feedback files guide guides help helpdesk home info jobs join legal link links login logout mail
  me moderation moderator news newsletter noreply official owner pages password pay payment payments photos postmaster
  press pricing profile public register root safety sales screen screens search shop signout signup site staff
  status store support sysadmin system team test trust update updates upload user username users verify webmaster welcome
  www anonymous everyone nobody

  adobe airbnb amazon apple bbc bing canva chatgpt chrome claude cloudflare discord disney dropbox ebay facebook figma
  github gmail google hotmail icloud instagram linkedin linktree lloyds meta metamask microsoft monzo mentimeter netflix
  notion office office365 onedrive openai outlook paypal pinterest powerpoint prezi reddit revolut royalmail sharepoint
  slack slido snapchat spotify stripe teams telegram tiktok trustpilot twitch twitter visa mastercard vevox vimeo whatsapp
  wikipedia yahoo youtube zoom hsbc barclays natwest santander
  gov govuk hmrc nhs police parliament dvla ofcom ofsted ucas jisc

  aberdeen aberystwyth aston bath birkbeck birmingham bolton bournemouth bradford brighton bristol brunel cambridge cardiff
  chester coventry cranfield derby dundee durham edinburgh essex exeter glasgow goldsmiths greenwich hertfordshire
  huddersfield hull imperial keele kent kings kingston lancaster leeds leicester lincoln liverpool loughborough lse lshtm
  manchester middlesex napier newcastle northampton northumbria nottingham oxford plymouth portsmouth qmul queens reading
  roehampton rhul salford sheffield soas southampton stirling strathclyde sunderland surrey sussex swansea teesside ucl
  ulster warwick westminster winchester wolverhampton york oxbridge
  cam kcl uea uwe uwl uclan ljmu mmu ntu dmu qub shu bcu lsbu uel ual
`;

/**
 * Kept for the site's own addresses, and refused only when a name is taken or changed: somebody may hold one already, and
 * a word moved above would stop that page being served. A plural is a word of its own: the skeleton does not fold it.
 */
const KEPT = `
  article event events learn templates template gallery community developer developers enterprise business education
  school schools teacher teachers student students classroom changelog roadmap trial upgrade plans notifications inbox
  android windows desktop mobile extension integrations partners affiliates referral rewards cookies license licenses
  media static sitemap robots manifest health webhook webhooks callback oauth present presentation presentations slides
  session sessions connect control remote camera timer clock stopwatch scoreboard wheel chess folder folders reserved
  example
`;

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/).map(skeleton));
const RESERVED = setOf(`${PATHS} ${WORDS}`);
const NEW_RESERVED = setOf(KEPT);
/** A name that says bloop anywhere speaks for bloop. */
const OWN = skeleton("bloop");

/** Why no page is at `name` (as `nameOf` gives it), or null. */
export function nameRefusal(name: string): "form" | "reserved" | null {
  if (!isPageName(name)) return "form";
  const key = skeleton(name);
  return RESERVED.has(key) || key.includes(OWN) ? "reserved" : null;
}

/** Why nobody can take or change to `name`, or null. Whether another account has it is the table's to say. */
export function newNameRefusal(name: string): "form" | "reserved" | null {
  if (!isNewPageName(name)) return "form";
  return nameRefusal(name) ?? (NEW_RESERVED.has(skeleton(name)) ? "reserved" : null);
}
