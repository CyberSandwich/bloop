/** A new module file's row in `GET /api/files`, for a page test's made-up server (phone-new-module.test.ts). */
export const listedRow = (fileId: string, name: string) => ({
  kind: "file",
  id: `${fileId}:1`,
  name,
  type: "bloop",
  modifiedAt: 0,
  size: 1,
  folderId: null,
});
