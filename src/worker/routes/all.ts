// Every API route of the Worker, in matching order: index.ts dispatches over it, test/route-access.test.ts tries each one.
import { publisherOf } from "../public/publisher.ts";
import { keepSetup, pagesFor, whileMine, whileOn } from "../public/site.ts";
import type { Route } from "../router.ts";
import { accountRoutes } from "./account.ts";
import { adminRoutes } from "./admin.ts";
import { adminPublicRoutes } from "./admin-public.ts";
import { authRoutes } from "./auth.ts";
import { controlRoutes } from "./control.ts";
import { devMailRoutes } from "./dev-mail.ts";
import { exportRoutes } from "./export.ts";
import { fileOriginRoutes } from "./fileorigin.ts";
import { fileRoutes } from "./files.ts";
import { healthRoutes } from "./health.ts";
import { hookRoutes } from "./hooks.ts";
import { joinRoutes } from "./join.ts";
import { libraryRoutes } from "./library.ts";
import { saveRoutes } from "./library-save.ts";
import { noteRoutes } from "./notes.ts";
import { oidcRoutes } from "./oidc.ts";
import { openRoutes } from "./open.ts";
import { pairingRoutes } from "./pairing.ts";
import { publicRoutes } from "./public.ts";
import { publicReportRoutes } from "./public-reports.ts";
import { reportRoutes } from "./reports.ts";
import { securityRoutes } from "./security.ts";
import { sessionLibraryRoutes } from "./session-library.ts";
import { signinRoutes } from "./signin.ts";
import { stageRoutes } from "./stage.ts";
import { thumbRoutes } from "./thumb.ts";
import { uploadRoutes } from "./uploads.ts";

/** First match wins. A module adds its routes here, one line each, and test/route-access.test.ts a row for each route. */
export const routes: readonly Route[] = [
  ...healthRoutes,
  ...pairingRoutes,
  ...fileRoutes,
  ...sessionLibraryRoutes,
  ...controlRoutes,
  ...joinRoutes,
  ...authRoutes,
  ...signinRoutes,
  ...oidcRoutes,
  ...openRoutes,
  ...exportRoutes,
  ...accountRoutes,
  ...securityRoutes,
  ...adminRoutes,
  ...hookRoutes,
  ...reportRoutes,
  ...devMailRoutes,
  ...uploadRoutes,
  ...stageRoutes,
  ...libraryRoutes,
  ...saveRoutes,
  ...fileOriginRoutes,
  ...noteRoutes,
  ...thumbRoutes,
  // Not `whileOn`: a report is read and decided also while the pages are off.
  ...adminPublicRoutes(publisherOf(keepSetup)),
  ...whileMine(publicRoutes(pagesFor)),
  ...whileOn(publicReportRoutes),
];
