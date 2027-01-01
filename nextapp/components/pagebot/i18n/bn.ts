// Bangla for the dashboard, keyed by the English text. Plain, everyday Bangla as shop owners speak it;
// English words people use as they are (অর্ডার, স্টক, পেজ, বট, ইনবক্স) are written in Bangla script.
// One file per area, so each screen's text is easy to find.

import { common } from "./bn/common";
import { shell } from "./bn/shell";
import { home } from "./bn/home";
import { settings } from "./bn/settings";
import { inbox } from "./bn/inbox";
import { orders } from "./bn/orders";
import { products } from "./bn/products";
import { playground } from "./bn/playground";

export const bn: Record<string, string> = {
  ...common,
  ...shell,
  ...home,
  ...settings,
  ...inbox,
  ...orders,
  ...products,
  ...playground,
};
