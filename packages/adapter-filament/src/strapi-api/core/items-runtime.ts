import type { WireChild, WireShape } from "./wire-shape";
import { runtimePhp } from "../../runtime-php";

export const ITEMS_PATH = "app/Support/StrapiItems.php";

/** Whether a repeatable's items link anything (files, relations) or hold items of their own. */
export const itemsLinkAnything = (c: WireChild): boolean =>
  c.media.length > 0 || c.relations.length > 0 || c.children.length > 0;

/** Whether a repeatable's items are written by `StrapiItems`: they link or hold anything, or keep their order and ids. */
export const writtenByItems = (c: WireChild): boolean =>
  itemsLinkAnything(c) || c.sequenced === true;

/** Whether a type writes items one by one: a repeatable's written by `StrapiItems`, or a zone's. */
export const writesItems = (shape: WireShape): boolean =>
  shape.children.some(writtenByItems) || shape.zones.length > 0;

/**
 * A repeatable component's items written one by one, as Strapi writes a component: each item's
 * columns, then its links (its to-one keys before it is saved, its files and to-many links once it
 * has an id), then the items of the repeatables inside it, all the way down. An item sent with its
 * id is kept and changed, one sent without is made, and those not sent go, in the order sent.
 */
export const emitStrapiItems = (): string =>
  runtimePhp(new URL("./php/app/Support/StrapiItems.php", import.meta.url));
