// A member's public name: its form, what counts as the same name, and the names nobody gets. Pure, for both Workers.
// `bloop.here/<name>` forwards to the public page, so every first path of the app is a reserved word here:
// test/public/names.test.ts reads the routes, pages and assets and fails when a new one is missing.

/** 3 to 30 of a-z, 0-9 and single hyphens inside; not digits alone. */
const FORM = /^(?=.{3,30}$)(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** How many names an account can have, those it left included: they stay its own. */
export const NAMES_MAX = 5;

/** What was typed, as a name is kept. */
export const nameOf = (typed: string): string => typed.trim().toLowerCase();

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
  assets
`;

/** Pages bloop may want, and what a stranger would trust: roles, services, universities by their short name. */
const WORDS = `
  about abuse accounts administrator app apps billing blog careers contact copyright dashboard docs download downloads
  explore faq features feedback files guide guides help helpdesk home info jobs join legal link links login logout mail
  me moderation moderator news newsletter noreply official owner page pages password pay payment payments photos postmaster
  press pricing profile public register root safety sales screen screens search settings shop signout signup site staff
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

const RESERVED: ReadonlySet<string> = new Set(`${PATHS} ${WORDS}`.trim().split(/\s+/).map(skeleton));
/** A name that says bloop anywhere speaks for bloop. */
const OWN = skeleton("bloop");

/** Why nobody can have `name` (as `nameOf` gives it), or null. Whether another account has it is the table's to say. */
export function nameRefusal(name: string): "form" | "reserved" | null {
  if (!FORM.test(name)) return "form";
  const key = skeleton(name);
  return RESERVED.has(key) || key.includes(OWN) ? "reserved" : null;
}
