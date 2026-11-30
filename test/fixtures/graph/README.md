# Graph fixtures

These JSON files are **synthetic**. They were written by hand from the shapes in Microsoft's documentation, not recorded from a real tenant, and every id, name, host and URL in them is made up.

`test/uploads.test.ts` (SRC-05) lists `children.json`; `test/edge.test.ts` (OPEN-04) resolves `item-foreign-host.json`.

| File | Shape it follows |
| --- | --- |
| `children.json` | [List children of a driveItem](https://learn.microsoft.com/graph/api/driveitem-list-children): a mix of decks, a macro deck, a Word file and a folder, deliberately out of date order. |
| `item-foreign-host.json` | [Get a driveItem](https://learn.microsoft.com/graph/api/driveitem-get) with a `@microsoft.graph.downloadUrl` on a host outside `GRAPH_DOWNLOAD_HOSTS`. |

The Graph calls are unverified against a live tenant until field check F-ENTRA. A fixture here passing says nothing about what Microsoft returns today; replace these with recorded responses from the demo tenant then.
