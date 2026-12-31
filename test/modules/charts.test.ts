// A chart drawn against a small stand-in for the document: a label is never read as markup.
import { beforeAll, expect, it, vi } from "vitest";

/** By a name the types do not follow: the drawing helper beside the charts leads to page types, which this project lacks. */
const WAY_IN = "../../public/js/modules/charts/index.js" as string;
type Data = { counts: [string, number, number?][] };
type Draw = (host: Node, data: Data) => void;
const { chart } = (await import(WAY_IN)) as { chart: (name: string) => Promise<Draw> };

class Node {
  attrs: Record<string, string> = {};
  kids: (Node | string)[] = [];
  tag: string;
  size = { width: 0, height: 0 };
  constructor(tag: string) {
    this.tag = tag;
  }
  getBoundingClientRect() {
    return this.size;
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  append(...kids: (Node | string)[]) {
    this.kids.push(...kids);
  }
  replaceChildren(...kids: (Node | string)[]) {
    this.kids = kids;
  }
}
const all = (node: Node): Node[] => [node, ...node.kids.flatMap((k) => (typeof k === "string" ? [] : all(k)))];
const said = (node: Node) => all(node).flatMap((n) => n.kids.filter((k) => typeof k === "string"));

beforeAll(() => {
  vi.stubGlobal("document", {
    createElementNS: (_: string, tag: string) => new Node(tag),
  });
});

it("shows a label as the words it is", async () => {
  const host = new Node("svg");
  (await chart("bar"))(host, { counts: [["<img src=x onerror=alert(1)>", 1]] });
  expect(said(host).join()).toContain("<img src=x");
});
