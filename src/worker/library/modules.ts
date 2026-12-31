// Which files are modules, and who the `modules` switch lets make, add and present them: everyone, the admin alone, or
// nobody (the default).
export const modulesOpen = async (value: string, isAdmin: () => boolean | Promise<boolean>): Promise<boolean> =>
  value === "on" || (value === "admin_only" && (await isAdmin()));
