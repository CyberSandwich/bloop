// The New Invite form of /admin (public/js/admin.js) while its fresh proof is asked, with the browser stubbed. Project `node`.
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  for (const part of ["stepup", "sections"]) vi.doUnmock(`../public/js/auth/${part}.js`);
  vi.unstubAllGlobals();
});

const element = () => {
  const heard: Record<string, (e: unknown) => unknown> = {};
  return {
    heard,
    value: "",
    textContent: "",
    hidden: false,
    disabled: false,
    readOnly: false,
    validity: { valid: true },
    classList: { toggle() {} },
    addEventListener: (type: string, listener: (e: unknown) => unknown) => (heard[type] = listener),
    removeAttribute() {},
    setAttribute() {},
    append() {},
    select() {},
  };
};

// The proof can take a minute: an address corrected meanwhile went out beside the first one.
it("sends one address, as it was when Send was pressed, however long the proof takes", async () => {
  const byId = new Map<string, ReturnType<typeof element>>();
  const get = (id: string) => byId.get(id) ?? byId.set(id, element()).get(id);
  vi.stubGlobal("document", { getElementById: get, createElement: element });
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("location", { hash: "" });
  const sent: unknown[] = [];
  let fresh = false;
  vi.stubGlobal(
    "fetch",
    async (_: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
      // The list under the form is not this case's: it never comes.
      if (init.method !== "POST") return new Promise(() => {});
      sent.push([JSON.parse(init.body ?? "").email, init.headers["Idempotency-Key"]]);
      return new Response(
        JSON.stringify(fresh ? { link: "https://b.test/i", mailed: true } : { code: "reauth_required" }),
        {
          status: fresh ? 200 : 401,
          headers: { "X-Bloop": "1", "Content-Type": "application/json" },
        },
      );
    },
  );
  let prove = (_: boolean) => {};
  const proveFresh = vi.fn(() => new Promise<boolean>((done) => (prove = done)));
  vi.doMock("../public/js/auth/stepup.js", () => ({ proveFresh }));
  vi.doMock("../public/js/auth/sections.js", () => ({ mountSections: () => ({ draw() {} }) }));
  await import(/* @vite-ignore */ new URL("../public/js/admin.js", import.meta.url).href);

  const [email, form] = [get("invite-email"), get("invite-form")];
  if (!email || !form) throw new Error("no form");
  email.value = "typo@example.test";
  const press = () => form.heard.submit?.({ preventDefault() {} });
  // Not awaited: the list it reads at the end never comes.
  void press();
  await vi.waitFor(() => expect(proveFresh).toHaveBeenCalledOnce());
  expect(email.readOnly).toBe(true);
  await press();
  fresh = true;
  prove(true);
  await vi.waitFor(() => expect(email.value).toBe(""));
  expect(email.readOnly).toBe(false);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});
